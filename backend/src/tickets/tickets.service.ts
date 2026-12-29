import { unlink } from 'fs/promises';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TemplatesService } from '../templates/templates.service';
import { ActivityService } from '../activity/activity.service';
import { MailerService } from '../mail/mailer.service';
import { ProductsService } from '../products/products.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CustomerProductsService } from '../customer-companies/customer-products.service';
import { CreateTicketDto } from './dto/create-ticket.dto';
import { UpdateTicketDto } from './dto/update-ticket.dto';
import { CreateWorklogDto, LogTimeDto, UpdateWorklogDto } from './dto/worklog.dto';
import { SETTLED_TASK_STATUSES, TICKET_READY_TASK_STATUSES, taskBellText } from '../tasks/task-status';
import { productOffForClient } from '../customer-companies/module-switch';
import { exportSheet as buildSheet, tenantDateFormat, importTemplate, readSheet, rowReader, asText, errorText, type ImportResult } from '../lib/spreadsheet';
import { TICKET_IMPORT_COLUMNS, TICKET_IMPORT_NOTES } from './ticket-import-sheet';
import { importDueDate, importStatusLabel, importTicketDate } from './ticket-import-values';
import { sspClientMatcher } from '../lib/ssp-client-match';
import { staffMatcher } from '../lib/staff-lookup';
import { TICKET_COLUMNS, type TicketSheetRow } from './ticket-sheet';
import {
  FREE_STATUS_LABELS, issueTypeLabel, offeredIssueTypes, pickLeastLoaded, routingIssueType, type AgentPicker,
} from './auto-assign';
import { formatTenantStamp, renderTicketTemplate, type TicketEmailFacts } from './ticket-email';
import { EmailTemplatesService } from '../email-templates/email-templates.service';
import { TICKET_LINK_QUERY } from '../email-templates/ticket-email-defaults';
import { ONE_EMAIL_RECIPIENT } from '../email-templates/one-email-defaults';
import { assertTicketTransportsDone } from '../transports/transport-rules';
import type { EmailTemplateContent } from '../email-templates/email-template-types';
import { technicalLeadFor } from './technical-lead';
import { assertChangeAllowed, changeRequestDraft, registersChange, rejectLinkedChangeRequest } from './change-request-register';
import { logCrActivity } from '../change-requests/cr-activity';
import { teamIds, teamTicketWhere } from './team-scope';
import { plansTicket } from '../resource-planner/planner-scope';
import { functionalHead, functionalTeam, headedScopes, headReassignTeam, isFunctionalOwner, techAssistanceEnabled } from './tech-assistance';
import { AWAITING_SAP_LABEL, closersMessage, FINISHING_STATUS_LABELS, isTickedTechLead, mayFinishTicket } from './ticket-closers';

import { NotificationRulesService } from '../notification-rules/notification-rules.service';
import type { NotificationEvent } from '../notification-rules/notification-vocab';
import { assertClientActive } from '../customer-companies/client-open-work';
import {
  fallbackBell, planDelivery, recipientsInOrder, rolesNamed, splitOneEmail,
  type Audience, type Delivery, type EventBell, type NotifyPerson, type PersonRole,
} from './ticket-notify';

/** The status label (lower-cased) that marks a ticket a duplicate and closes it. */
const DUPLICATE_LABEL = 'duplicate';

const FIELD_KEY_TO_DTO_PROP: Record<string, keyof CreateTicketDto> = {
  requestorName: 'requestorName',
  customerName: 'customerName',
  department: 'department',
  requestorContact: 'requestorContact',
  priority: 'priority',
  ticketCategory: 'ticketCategory',
  subCategory: 'subCategory',
  consultantType: 'consultantType',
  technicians: 'technicianUserIds',
  notifyEmails: 'notifyEmails',
  dueDate: 'dueDate',
  expectedResolutionDate: 'expectedResolutionDate',
  subject: 'subject',
  description: 'description',
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** Fallback reopen window for a tenant whose row predates the setting. */
const DEFAULT_REOPEN_WINDOW_DAYS = 30;
const DEFAULT_MAX_REOPENS = 3;
/** Fallback auto-close window for a tenant whose row predates the setting. */
const DEFAULT_AUTO_CLOSE_DAYS = 3;
/** The Ticket Status value every reopen writes (client request); see `reopenedStatus`. */
const REOPENED_STATUS = 'Reopened';
/*
 * Statuses the status emails and the SLA escalation key off — by the tenant's
 * *label*, lower-cased (`statusLabel`), so a renamed value still counts.
 */
/** Waiting on the client: asks them for information (template 5), and pauses escalation. */
const AWAITING_CLIENT_STATUS = 'awaiting end-user response';
/** Waiting on someone else: pauses escalation too. */
const ON_HOLD_STATUS = 'on hold';
/**
 * Not feasible — awaiting SAP (client request, reworked): **final, like Rejected** —
 * status, agent, tasks, time and Resolve never change again, Admins included — and
 * counted with the resolved / closed tickets. The move into it needs a note of
 * what SAP owes (`sapNote`), nothing else. Its SLA clock stops for good.
 */
const AWAITING_SAP_STATUS = AWAITING_SAP_LABEL;
/** The statuses that stop the SLA clock while a ticket stands in them (and resume it on leaving). */
const SLA_PAUSING_STATUSES = [AWAITING_CLIENT_STATUS];
/** Final statuses: the ticket takes no further change of any kind (client request). */
const FINAL_STATUS_LABELS = ['rejected', DUPLICATE_LABEL, AWAITING_SAP_STATUS];
/** Being worked on: tells the client so (template 7); where a client's response returns it. */
const IN_PROGRESS_STATUS = 'in progress';

function isEmpty(value: unknown) {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** SSP's pending-ticket report runs to a few thousand rows (one per ticket and module). */
const MAX_TICKET_IMPORT_ROWS = 20_000;
/** The Log time card's cap: hours one person may log on one ticket in a day (client request). */
const TIME_LOG_DAILY_MAX = 9;

/** The authenticated user viewing/acting on tickets. Admins see all; others only their assigned tickets. */
export type TicketViewer = { id: string; roles: string[]; customerCompanyId?: string | null };

/**
 * What a spreadsheet import carries over from the old system (`importSheet`):
 * its ticket number, its date (the SLA clock runs from it) and its status.
 */
export type ImportedTicketFacts = {
  ticketNumber?: string;
  createdAt?: Date;
  ticketStatus?: string;
  /** The status pauses the SLA clock (Awaiting End-user Response / Awaiting from SAP). */
  pausesSla?: boolean;
  /** The note of what SAP owes, for a ticket imported as Awaiting from SAP. */
  sapNote?: string;
  /** Tell nobody: no email and no bell (the import of an old backlog). */
  silent?: boolean;
  /**
   * SSP's "Solution Provided" (client request): the ticket comes in Resolved
   * from the moment of import, with these resolution notes, so the client's
   * acknowledge / reopen window — and the auto-close after it — starts then.
   */
  resolution?: string;
};
/** The coordinates a worklog's hours are charged against: the ticket's customer + product. */
type WorklogTicket = { id: string; customerCompanyId: string | null; productId: string | null; chargeByEstimate: boolean };
/** An agent on either side of a reassignment. */
/** `phone` feeds the contact lines of the reassignment email's agent rows (`agentContact`). */
type Agent = { id: string; username: string; name?: string | null; email: string | null; phone?: string | null };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** A person as other people read them: their full name, else their login. */
const displayName = (u: { name?: string | null; username?: string | null }) =>
  u.name?.trim() || u.username || '';
/**
 * An agent as a ticket email's table names them: full name, then mobile and
 * email on lines of their own (client request) — a line with nothing on record
 * is left out rather than shown blank. Several agents are a blank line apart.
 */
const agentContact = (users: { name?: string | null; username?: string | null; email?: string | null; phone?: string | null }[]) =>
  users
    .map((u) => [
      displayName(u),
      u.phone?.trim() ? `Mobile: ${u.phone.trim()}` : null,
      u.email?.trim() ? `Email: ${u.email.trim()}` : null,
    ].filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n');

/** What every ticket email needs to load its facts (`ticketEmailFacts`). */
type EmailTicket = { id: string; ticketNumber: string; subject: string };
/** A ticket as `fireEvent` reads it: who it is for, and the people around it. */
type NotifyTicket = EmailTicket & {
  customerCompanyId: string | null;
  productId: string | null;
  requestorUserId: string | null;
  requestorEmail: string | null;
  requestorName: string | null;
  resolvedById?: string | null;
};
/** What one ticket event says, per recipient role or audience; anything unset falls back to a plain notice. */
type EventContext = {
  ticket: NotifyTicket;
  /** Whoever caused it. Staff are never told of their own action; a client is (it is their receipt). */
  actorId?: string | null;
  /** People a role names that the ticket row can't tell (e.g. the agents either side of a reassignment). */
  people?: Partial<Record<PersonRole, NotifyPerson[]>>;
  /**
   * The emails' words are the tenant's email templates (client request); the
   * sender picks the situation (`variant`), fills the placeholders (`vars`)
   * and supplies the event's own rows (`extraFacts`).
   */
  variant?: string;
  vars?: Record<string, string | null | undefined>;
  extraFacts?: Record<string, string | null | undefined>;
  bell?: Partial<Record<PersonRole | Audience, EventBell>>;
  /** Appended to a fallback bell's body. */
  detail?: string | null;
  /** Roles this one occurrence leaves out because they are told another way. */
  skipRoles?: PersonRole[];
  skipUserIds?: (string | null | undefined)[];
  /** People who keep their bell but get no email this time (already emailed another way). */
  emailSkipUserIds?: (string | null | undefined)[];
  /** Bells only this time (a client's emailed reply has already reached the agent). */
  emailOff?: boolean;
};

const isAdmin = (viewer: TicketViewer) => viewer.roles.includes('Admin');
// Customer side = a company's own admin + its employees.
const isCustomerAdmin = (viewer: TicketViewer) => viewer.roles.includes('CustomerAdmin');
const isCustomerSide = (viewer: TicketViewer) =>
  viewer.roles.includes('Customer') || viewer.roles.includes('CustomerAdmin');
// An employee is a customer-side user who is NOT their company's admin.
const isCustomerEmployee = (viewer: TicketViewer) => isCustomerSide(viewer) && !isCustomerAdmin(viewer);

@Injectable()
export class TicketsService {
  private readonly logger = new Logger(TicketsService.name);

  constructor(
    private prisma: PrismaService,
    private templatesService: TemplatesService,
    private activity: ActivityService,
    private mailer: MailerService,
    private products: ProductsService,
    private notifications: NotificationsService,
    private customerProducts: CustomerProductsService,
    private notificationRules: NotificationRulesService,
    private emailTemplates: EmailTemplatesService,
  ) {}

  async create(dto: CreateTicketDto, clientId: string, actorId: string, viewer?: TicketViewer, imported?: ImportedTicketFacts) {
    // A customer ticket becomes active immediately and is auto-routed to a
    // consultant — unless its template needs approval (below). A customer can
    // only raise a ticket under their own company and can't self-assign
    // technicians (forced server-side).
    const isCustomerTicket = viewer ? isCustomerSide(viewer) : false;
    let requestorDefaults: { name?: string; email?: string; companyId?: string } = {};
    if (viewer && isCustomerSide(viewer)) {
      // A customer must belong to a company; otherwise the ticket would be
      // orphaned (no company) and invisible even to its own creator.
      if (!viewer.customerCompanyId) {
        throw new BadRequestException('Your account is not linked to a customer company');
      }
      const me = await this.prisma.user.findUnique({
        where: { id: viewer.id },
        select: { username: true, name: true, email: true },
      });
      await assertClientActive(this.prisma, clientId, viewer.customerCompanyId);
      dto = {
        ...dto,
        customerCompanyId: viewer.customerCompanyId ?? undefined,
        technicianUserIds: [],
        requestorUserId: viewer.id,
      } as CreateTicketDto & { requestorUserId?: string };
      // The requester of record by full name (it greets them in every email) —
      // a username is often an employee id (client request).
      requestorDefaults = { name: me ? displayName(me) : undefined, email: me?.email, companyId: viewer.customerCompanyId ?? undefined };
      // A client whose support hours are spent may be barred from raising more
      // tickets — configured per pool on the client screen. Staff-raised tickets
      // are never gated.
      await this.customerProducts.assertMayRaiseTicket(
        clientId, viewer.customerCompanyId, dto.productId ?? null,
      );
    } else if (!dto.requestorName?.trim() && !dto.requestorEmail?.trim()) {
      // Staff raising a ticket with no requester named: the person who raised it
      // is the requester of record (client request — it used to read "—"). Name
      // only: no email, so no client-facing mail is redirected to the raiser.
      const me = await this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } });
      if (me) requestorDefaults = { name: me.name?.trim() || me.username };
    }
    // Modules switched off for this client on their product screen can't be
    // named on their new tickets, and with every module off the product itself
    // is inactive for them. The form no longer offers either; this closes the
    // API behind it. Internal tickets have no client, so nothing to check.
    if (dto.customerCompanyId && dto.productId) {
      const link = await this.prisma.customerCompanyProduct.findFirst({
        where: { customerCompanyId: dto.customerCompanyId, productId: dto.productId, customerCompany: { clientId } },
        select: { inactiveModuleIds: true, switchedOff: true, product: { select: { name: true, modules: { select: { id: true } } } } },
      });
      if (link?.switchedOff) {
        throw new BadRequestException(`${link.product.name} is switched off for this client.`);
      }
      if (link && productOffForClient(link.product.modules.map((m) => m.id), link.inactiveModuleIds)) {
        throw new BadRequestException(`${link.product.name} is inactive for this client — every one of its modules is switched off.`);
      }
      if (dto.moduleId && link?.inactiveModuleIds.includes(dto.moduleId)) {
        throw new BadRequestException(`That module is switched off for this client and can't be used on a new ticket.`);
      }
    }

    const template = await this.templatesService.getById(
      dto.templateId,
      clientId,
    );
    // A template that needs approval (Change Request) holds an agent's or a
    // customer's ticket at PENDING until a tenant Admin decides it; an Admin's
    // own ticket goes straight through. While it waits nobody is assigned and
    // its SLA clock does not run — both start in `approve()`.
    // A Change Request ticket is held for the Admin whoever raises it, an Admin
    // included (client request): it arrives unassigned, and approving it is what
    // accepts the change (`approveChangeRequest`).
    const needsProviderApproval =
      registersChange(template) || (template.requiresApproval && !(viewer && isAdmin(viewer)));
    // On a template that needs approval, a customer's *employee* asks their own
    // company admin first (PENDING_CUSTOMER), who forwards it to the provider's
    // Admin (PENDING). Any other ticket an employee raises is live at once — the
    // every-ticket company-admin approval was withdrawn (client request). A
    // customer admin's own request, and an agent's, go straight to the Admin; a
    // company with no active customer admin has nobody to ask, so it does too.
    const needsCustomerApproval =
      needsProviderApproval && !!viewer && isCustomerEmployee(viewer) &&
      (await this.hasCustomerAdmin(clientId, viewer.customerCompanyId));
    // Held: no assignee, no routing and no deadline until the last approval.
    const needsApproval = needsProviderApproval || needsCustomerApproval;
    if (imported?.ticketStatus && needsApproval) {
      throw new BadRequestException(`A ticket on ${template.name} waits for approval, so it can't be imported with a status`);
    }
    if (needsApproval) dto = { ...dto, technicianUserIds: [] };

    // With technical assistance categories on, a ticket is never given to a
    // technical consultant — a hand-picked agent must be a functional one.
    if (dto.technicianUserIds?.length && dto.productId && (await techAssistanceEnabled(this.prisma, clientId))) {
      const team = await functionalTeam(this.prisma, clientId, {
        customerCompanyId: dto.customerCompanyId ?? null, productId: dto.productId, moduleId: dto.moduleId ?? null,
      });
      if (dto.technicianUserIds.some((uid) => !team.includes(uid))) {
        throw new BadRequestException("A ticket can only be assigned to one of this product's functional consultants");
      }
    }

    // Server-side is the source of truth for "required" — it's tenant-configured
    // data, so the client's zod validation alone can't be trusted. We also
    // collect custom-field values into the JSONB bag here.
    const missing: string[] = [];
    const customFields: Record<string, unknown> = {};
    for (const field of template.fields) {
      if (field.visibility !== 'VISIBLE') continue;

      // Custom fields and JSON-backed catalog fields (request type, customer
      // confirmation, root cause) persist into the customFields JSONB bag.
      const jsonBacked = field.isCustom || field.storage === 'json';
      if (jsonBacked) {
        const value = dto.customFields?.[field.fieldKey];
        if (
          field.requirement === 'MANDATORY' &&
          !field.systemManaged &&
          isEmpty(value)
        ) {
          missing.push(field.label);
        }
        // FILE fields aren't persisted in JSONB (no per-field upload yet).
        if (!isEmpty(value) && field.dataType !== 'FILE') {
          customFields[field.fieldKey] = value;
        }
        continue;
      }

      if (field.systemManaged || field.requirement !== 'MANDATORY') continue;
      const dtoProp = FIELD_KEY_TO_DTO_PROP[field.fieldKey];
      if (!dtoProp) continue; // e.g. attachments — enforced client-side only for now
      if (isEmpty(dto[dtoProp])) missing.push(field.label);
    }
    const hasIssueType = template.fields.some((f) => f.fieldKey === 'consultantType' && f.visibility === 'VISIBLE');
    if (missing.length > 0) {
      throw new BadRequestException(
        `Missing required field(s): ${missing.join(', ')}`,
      );
    }

    const defaultStatusOption = await this.prisma.picklistOption.findFirst({
      where: { clientId, listKey: 'ticketStatus', isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
    const ticketStatus = imported?.ticketStatus ?? defaultStatusOption?.value ?? 'New';

    // A Change template's ticket is registered in Change Management in the same
    // transaction (client request). The client's contract must cover CRs —
    // checked first, so a refusal leaves no ticket behind.
    let crDraft: Awaited<ReturnType<typeof changeRequestDraft>> | null = null;
    if (registersChange(template)) {
      const companyId = dto.customerCompanyId ?? null;
      await assertChangeAllowed(this.prisma, clientId, companyId, dto.productId ?? null);
      const me = await this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } });
      crDraft = await changeRequestDraft(this.prisma, clientId, template, {
        subject: dto.subject ?? '',
        description: dto.description ?? '',
        customerCompanyId: companyId,
        productId: dto.productId ?? null,
        moduleId: dto.moduleId ?? null,
        priority: dto.priority ?? null,
        requestorName: dto.requestorName ?? requestorDefaults.name ?? null,
        customFields,
      }, { id: actorId, name: me ? displayName(me) : null });
    }

    // SLA: auto-fill resolution target + Due Date from the SLA policy for this priority.
    let slaHours: number | undefined;
    let slaDue: Date | undefined;
    if (dto.priority) {
      const sla = await this.prisma.slaPolicy.findFirst({
        where: { clientId, priority: dto.priority, isActive: true },
      });
      if (sla) {
        slaHours = sla.resolutionHours;
        // An imported ticket's clock runs from its own date (`imported.createdAt`).
        slaDue = new Date((imported?.createdAt?.getTime() ?? Date.now()) + sla.resolutionHours * 3600 * 1000);
      }
    }

    // The due date the ticket gets: one given (an imported Committed Date), else the SLA's.
    const dueAt = dto.dueDate ? new Date(dto.dueDate) : slaDue;

    const ticket = await this.prisma.$transaction(async (tx) => {
      // An imported ticket keeps its old system's number and takes none of ours.
      const ticketNumber = imported?.ticketNumber ?? `TCK-${String((await tx.client.update({
        where: { id: clientId },
        data: { ticketSequence: { increment: 1 } },
      })).ticketSequence).padStart(6, '0')}`;

      const created = await tx.ticket.create({
        data: {
          clientId,
          ticketNumber,
          templateId: template.id,
          ticketStatus,
          // Seeded on creation so a brand-new ticket already reports how long it
          // has stood in its opening status, rather than nothing until someone
          // touches it.
          statusChangedAt: imported?.resolution ? new Date() : imported?.createdAt ?? new Date(),
          ...(imported?.createdAt && { createdAt: imported.createdAt }),
          ...(imported?.resolution && { resolvedAt: new Date(), resolution: imported.resolution }),
          ...(imported?.sapNote && { awaitingSapNote: imported.sapNote }),
          // An imported backlog already past its due date is marked escalated, so
          // the hourly sweep doesn't mail an escalation for every old ticket.
          ...(imported && dueAt && !needsApproval && dueAt < new Date() && { slaEscalatedFor: dueAt }),
          ...(imported?.pausesSla && dueAt && !needsApproval && { slaPausedAt: new Date() }),
          approvalStatus: needsCustomerApproval ? 'PENDING_CUSTOMER' : needsApproval ? 'PENDING' : 'NONE',
          productId: dto.productId,
          moduleId: dto.moduleId,
          // Stored only when the template carries Issue type and one was picked
          // (client request); otherwise blank, and routing uses the default.
          consultantType: hasIssueType ? dto.consultantType : undefined,
          requestorName: dto.requestorName ?? requestorDefaults.name,
          requestorEmail: dto.requestorEmail ?? requestorDefaults.email,
          requestorUserId: (dto as { requestorUserId?: string }).requestorUserId,
          customerName: dto.customerName,
          customerCompanyId: dto.customerCompanyId,
          department: dto.department,
          requestorContact: dto.requestorContact,
          priority: dto.priority,
          ticketCategory: dto.ticketCategory,
          subCategory: dto.subCategory,
          notifyEmails: dto.notifyEmails ?? [],
          // A held ticket keeps its SLA hours but no deadline yet: the clock
          // starts on approval, so time spent waiting never counts against it.
          dueDate: dto.dueDate ? new Date(dto.dueDate) : needsApproval ? undefined : slaDue,
          expectedResolutionDate: dto.expectedResolutionDate
            ? new Date(dto.expectedResolutionDate)
            : needsApproval ? undefined : slaDue,
          slaHours,
          subject: dto.subject ?? '',
          description: dto.description ?? '',
          customFields: customFields as Prisma.InputJsonValue,
          createdBy: actorId,
          updatedBy: actorId,
          technicians: dto.technicianUserIds?.length
            ? { create: dto.technicianUserIds.map((userId) => ({ userId })) }
            : undefined,
        },
        include: { technicians: true, template: true },
      });
      // Registered in Change Management, linked back to this ticket, with the
      // first line of its history.
      let changeRequest: { id: string; crNumber: string } | null = null;
      if (crDraft) {
        const seq = await tx.client.update({ where: { id: clientId }, data: { crSequence: { increment: 1 } } });
        const crNumber = `CR-${String(seq.crSequence).padStart(6, '0')}`;
        const draft = crDraft(ticketNumber);
        changeRequest = await tx.changeRequest.create({
          data: {
            ...draft, crNumber, ticketId: created.id,
            activities: {
              create: {
                clientId, actorUserId: actorId, actorName: draft.createdByName ?? null,
                type: 'CREATED', summary: `Registered from ticket ${ticketNumber}`,
              },
            },
          },
          select: { id: true, crNumber: true },
        });
      }
      return Object.assign(created, { crNumber: changeRequest?.crNumber ?? null });
    });

    await this.activity.log({
      ticketId: ticket.id,
      actorUserId: actorId,
      type: 'CREATED',
      summary: imported ? 'Ticket imported' : 'Ticket created',
      at: imported?.createdAt,
    });
    if (imported?.resolution) {
      await this.activity.log({
        ticketId: ticket.id,
        actorUserId: actorId,
        type: 'RESOLVED',
        summary: 'Imported as Resolved — the solution was provided in SSP',
      });
    }
    if (ticket.crNumber) {
      await this.activity.log({
        ticketId: ticket.id,
        actorUserId: actorId,
        type: 'CR_REGISTERED',
        summary: `Registered in Change Request as ${ticket.crNumber}`,
        meta: { crNumber: ticket.crNumber },
      });
    }

    // A ticket held for approval is not live yet: its raiser is told it waits
    // for approval (the approval flow, not one of the Email Configuration
    // events), and 1. Created goes out on its last approval (`openHeldTicket`).
    if (isCustomerTicket && viewer && needsApproval) {
      const me = await this.prisma.user.findUnique({ where: { id: viewer.id }, select: { username: true, name: true, email: true } });
      await this.mailEach(
        clientId,
        ticket,
        [{ email: me?.email || ticket.requestorEmail, username: me?.username, name: me?.name }],
        { event: 'TICKET_HELD_RECEIPT', recipient: 'RAISER' },
        `the receipt for ${ticket.ticketNumber}`,
      );
      await this.bellHeldReceipt(clientId, ticket, viewer.id, needsCustomerApproval);
    }

    // An imported ticket is announced to nobody — the old system already told
    // everyone about it, so its email and bells would all be noise.
    if (needsCustomerApproval && !imported?.silent) {
      await this.notifyCustomerApprovalRequested(clientId, ticket, template.name, actorId, needsProviderApproval);
    } else if (needsApproval && !imported?.silent) {
      await this.notifyApprovalRequested(clientId, ticket, template.name, actorId);
    }

    // Live now: a client's ticket is routed, then Created and the assignment go out.
    if (!needsApproval && !imported?.silent) {
      const staffRule = isCustomerTicket ? null : await this.staffClientRouting(clientId, ticket, actorId, !!dto.technicianUserIds?.length);
      await this.goLive(clientId, ticket, actorId, {
        routes: isCustomerTicket || !!staffRule?.routes,
        assignTo: staffRule?.assignTo,
        variant: 'raised',
      });
    }

    const saved = await this.prisma.ticket.findUnique({ where: { id: ticket.id }, include: { technicians: { include: { user: { select: { id: true, username: true, name: true } } } }, template: true } });
    return saved && { ...saved, crNumber: ticket.crNumber };
  }

  /**
   * Auto-route a customer ticket (client request). Three steps, in order:
   * (1) the client's consultants for this product, (2) the client's default
   * consultants, (3) the Products screen's consultants — each read per module
   * or for the whole product, as the product's "Assign consultants" mode says.
   * Within a step only the ticket's issue type is offered (`routingIssueType`:
   * the one picked, else the organization's default), and the agent holding the
   * fewest open tickets takes it — the primary on a tie — so long as they are
   * active and below the organization's max (`agentPicker`). A step is left
   * only when everyone in it is full; when every step is, the ticket stays
   * unassigned for the project manager to assign.
   *
   * The whole block is gated on the client's own `autoAssignTickets` switch —
   * off means every ticket they raise is assigned by hand. Racy by design: two
   * tickets created in the same instant can both see the same agent's load.
   *
   * Runs at creation, or at approval for a ticket that was held. Notifies
   * nobody itself — `goLive` announces what it found.
   */
  private async autoRoute(
    clientId: string,
    ticket: {
      id: string; ticketNumber: string; subject: string;
      customerCompanyId: string | null; productId: string | null; moduleId: string | null; consultantType: string | null;
    },
    actorId: string,
  ): Promise<{ agent: Agent | null; unassigned: string | null }> {
    if (!(await this.customerProducts.autoAssignEnabled(clientId, ticket.customerCompanyId))) {
      // Manual routing for this client: the project manager assigns it.
      return { agent: null, unassigned: 'auto-assignment is off for this client' };
    }
    // Technical assistance categories on (client request): the ticket goes to
    // the functional head — the primary Functional consultant on the client's
    // product page for its module — whatever they already hold.
    if (ticket.productId && (await techAssistanceEnabled(this.prisma, clientId))) {
      const head = await functionalHead(this.prisma, clientId, ticket);
      return head
        ? this.recordAutoAssignment(ticket.id, head, actorId)
        : { agent: null, unassigned: "no primary functional consultant is set for its module on the client's product" };
    }
    const [org, product] = await Promise.all([
      this.prisma.client.findUnique({ where: { id: clientId }, select: { defaultIssueType: true } }),
      ticket.productId
        ? this.prisma.product.findFirst({
            where: { id: ticket.productId, clientId },
            select: { consultantMode: true, tracks: true, modules: { where: { id: ticket.moduleId ?? '__none__' }, select: { id: true, tracks: true } } },
          })
        : null,
    ]);
    const byModule = product?.consultantMode === 'MODULES';
    const mod = byModule ? product?.modules[0] : undefined;
    const track = routingIssueType(
      ticket.consultantType,
      org?.defaultIssueType ?? 'TECHNICAL',
      offeredIssueTypes(mod ? mod.tracks : product?.tracks ?? []),
    );
    const pick = await this.agentPicker(clientId);
    // 1) & 2) The client's consultants for this product, then their defaults.
    let assignedConsultantId = await this.customerProducts.resolveCustomerConsultant(
      clientId, ticket.customerCompanyId, ticket.productId, byModule ? ticket.moduleId : null, track, pick,
    );
    // 3) The Products screen's consultants, in the product's own mode.
    if (!assignedConsultantId && ticket.productId && product) {
      assignedConsultantId = byModule
        ? mod ? await this.products.resolveConsultant(clientId, mod.id, track, pick) : null
        : await this.products.resolveProductConsultant(clientId, ticket.productId, track, pick);
    }
    if (!assignedConsultantId) {
      // Everyone at every step is full: it waits for the project manager.
      return { agent: null, unassigned: 'every consultant for it is busy' };
    }
    return this.recordAutoAssignment(ticket.id, assignedConsultantId, actorId);
  }

  /**
   * A client's ticket raised by staff (client request): with the client's
   * auto-assign on it is routed like the client's own tickets; with it off it
   * goes to the staff member who raised it. An agent picked on the form wins,
   * and an internal ticket (no client) stays unassigned for an Admin.
   */
  private async staffClientRouting(
    clientId: string, ticket: { customerCompanyId: string | null }, raiserId: string | null, agentPicked: boolean,
  ): Promise<{ routes: boolean; assignTo: string | null }> {
    if (!ticket.customerCompanyId || agentPicked) return { routes: false, assignTo: null };
    if (await this.customerProducts.autoAssignEnabled(clientId, ticket.customerCompanyId)) return { routes: true, assignTo: null };
    if (!raiserId) return { routes: false, assignTo: null };
    const raiser = await this.prisma.user.findFirst({
      where: { id: raiserId, clientId, isActive: true, customerCompanyId: null },
      select: { id: true },
    });
    return { routes: false, assignTo: raiser?.id ?? null };
  }

  /** The raiser takes their own client ticket (`staffClientRouting`). */
  private async recordRaiserAssignment(ticketId: string, userId: string, actorId: string) {
    await this.prisma.ticketTechnician.create({ data: { ticketId, userId } });
    const c = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, name: true, email: true, phone: true },
    });
    await this.activity.log({
      ticketId,
      actorUserId: actorId,
      type: 'ASSIGNED',
      summary: `Assigned to ${c ? displayName(c) : 'the raiser'}`,
      meta: { userIds: [userId], raiser: true },
    });
    return { agent: c, unassigned: null };
  }

  private async recordAutoAssignment(ticketId: string, userId: string, actorId: string) {
    await this.prisma.ticketTechnician.create({ data: { ticketId, userId } });
    const c = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, name: true, email: true, phone: true },
    });
    await this.activity.log({
      ticketId,
      actorUserId: actorId,
      type: 'ASSIGNED',
      // Full name, not username — a username is often an employee id (client request).
      summary: `Auto-assigned to ${c ? displayName(c) : 'consultant'}`,
      meta: { userId, auto: true },
    });
    return { agent: c, unassigned: null };
  }

  /**
   * A ticket becomes live work — on creation, or on its last approval. A
   * client's ticket is routed first (`autoRoute`), then 1. Created goes out,
   * then 2. Assigned / 4. Accepted for the agent it was routed to — or, when
   * nobody could take it, the project manager's "needs an agent" alert, which
   * replaces their Created notice (one bell, not two; client request).
   */
  private async goLive(
    clientId: string,
    ticket: NotifyTicket & { moduleId: string | null; consultantType: string | null },
    actorId: string,
    opts: {
      routes: boolean; variant: 'raised' | 'approved' | 'companyApproved'; approverName?: string | null; ackBody?: string; skipRoles?: PersonRole[];
      /** Assign this staff member instead of routing — staff raising a client's ticket with auto-assign off. */
      assignTo?: string | null;
    },
  ) {
    const route = opts.routes
      ? await this.autoRoute(clientId, ticket, actorId)
      : opts.assignTo ? await this.recordRaiserAssignment(ticket.id, opts.assignTo, actorId) : null;
    const n = ticket.ticketNumber;
    const label = `${n} — ${ticket.subject}`;
    await this.fireEvent(clientId, 'TICKET_CREATED', {
      ticket,
      actorId,
      skipRoles: [...(opts.skipRoles ?? []), ...(route?.unassigned ? (['PROJECT_MANAGER'] as const) : [])],
      variant: opts.variant,
      vars: { approverName: opts.approverName },
      bell: {
        client: {
          type: 'TICKET_ACK', title: 'Ticket received',
          body: opts.ackBody ?? `We've received your ticket ${n} and will get back to you shortly.`,
        },
        PROJECT_MANAGER: { type: 'PM_TICKET_CREATED', title: 'New ticket on your project', body: label },
        staff: { type: 'TICKET_CREATED', title: 'New ticket created', body: `New ticket ${label}` },
        agent: { type: 'TICKET_CREATED', title: 'New ticket', body: label },
      },
    });
    if (route?.agent) await this.announceAssignment(clientId, ticket, actorId, [], [route.agent]);
    else if (route?.unassigned) await this.alertProjectManagerUnassigned(clientId, ticket, route.unassigned, [actorId]);
  }

  /** The raiser of a held ticket: "Sent for approval" (to their company admin) or "Ticket received". */
  private async bellHeldReceipt(clientId: string, ticket: EmailTicket, userId: string, toCompanyAdmin: boolean) {
    await this.notifications
      .notify(
        toCompanyAdmin
          ? {
              clientId, userId, type: 'TICKET_SENT_FOR_APPROVAL', ticketId: ticket.id,
              title: 'Sent for approval',
              body: `Your ticket ${ticket.ticketNumber} has been sent to your company admin for approval.`,
            }
          : {
              clientId, userId, type: 'TICKET_ACK', ticketId: ticket.id,
              title: 'Ticket received',
              body: `We've received your ticket ${ticket.ticketNumber} and will get back to you shortly.`,
            },
      )
      .catch((err) => this.logger.error('Failed to bell the raiser of a held ticket', err instanceof Error ? err.stack : String(err)));
  }

  /**
   * A change of agent: a first agent is 2. Ticket Assigned (+ 4. Ticket
   * Accepted for the client), anything else — a handover, or nobody — is
   * 3. Ticket Reassigned. Who hears of it is the Email Configuration; this
   * only says it, per audience. Shared by manual assignment and auto-routing.
   */
  private async announceAssignment(clientId: string, ticket: NotifyTicket, actorId: string, previous: Agent[], incoming: Agent[]) {
    const n = ticket.ticketNumber;
    const label = `${n} — ${ticket.subject}`;
    // Full names, not usernames — a username is often an employee id (client request).
    const to = incoming.map(displayName).join(', ');
    const from = previous.map(displayName).join(', ');
    const asPeople = (xs: Agent[]): NotifyPerson[] => xs.map((u) => ({ id: u.id, email: u.email, name: u.name, username: u.username }));
    const toAgent: EventBell = { type: 'TICKET_ASSIGNED', title: 'Ticket assigned to you', body: `You've been assigned ${label}` };

    if (!previous.length && incoming.length) {
      await this.fireEvent(clientId, 'TICKET_ASSIGNED', {
        ticket, actorId,
        people: { ASSIGNED_AGENT: asPeople(incoming), NEW_ASSIGNED_AGENT: asPeople(incoming) },
        vars: { to },
        bell: {
          agent: toAgent,
          PROJECT_MANAGER: { type: 'PM_TICKET_ASSIGNED', title: 'Ticket assigned', body: `${label} · to ${to}` },
          staff: { type: 'TICKET_ASSIGNED', title: 'Ticket assigned', body: `${label} has been assigned to ${to}.` },
          client: { type: 'TICKET_ASSIGNED', title: 'Ticket assigned', body: `${label} has been assigned to ${to}.` },
        },
      });
      await this.fireEvent(clientId, 'TICKET_ACCEPTED', {
        ticket, actorId,
        people: { ASSIGNED_AGENT: asPeople(incoming), NEW_ASSIGNED_AGENT: asPeople(incoming) },
        vars: { to },
        bell: { client: { type: 'TICKET_ACCEPTED', title: 'Ticket accepted', body: `${label} has been assigned to ${to}.` } },
        detail: `assigned to ${to}`,
      });
      return;
    }

    const summary = incoming.length
      ? `${label} has moved from ${from} to ${to}.`
      : `${label} is no longer assigned to anyone.`;
    await this.fireEvent(clientId, 'TICKET_REASSIGNED', {
      ticket, actorId,
      people: {
        NEW_ASSIGNED_AGENT: asPeople(incoming),
        ASSIGNED_AGENT: asPeople(incoming),
        PREVIOUS_AGENT: asPeople(previous.filter((p) => !incoming.some((x) => x.id === p.id))),
      },
      // Handed over, or left with nobody — the template says which.
      variant: incoming.length ? 'handover' : 'unassigned',
      vars: { to, from },
      // The email's Previous / New Assigned Agent rows carry each agent's mobile
      // and email too, like every Assigned Agent row.
      extraFacts: { previousAgent: agentContact(previous), newAgent: agentContact(incoming) },
      bell: {
        NEW_ASSIGNED_AGENT: toAgent,
        ASSIGNED_AGENT: toAgent,
        PREVIOUS_AGENT: {
          type: 'TICKET_UNASSIGNED', title: 'Ticket reassigned',
          body: incoming.length ? `${label} has been handed over to ${to}.` : `${label} is no longer assigned to you.`,
        },
        PROJECT_MANAGER: { type: 'PM_TICKET_ASSIGNED', title: 'Ticket assigned', body: `${label} · ${incoming.length ? `to ${to}` : 'now unassigned'}` },
        client: { type: 'TICKET_REASSIGNED', title: incoming.length ? 'Ticket reassigned' : 'Ticket unassigned', body: summary },
        staff: { type: 'TICKET_REASSIGNED', title: incoming.length ? 'Ticket reassigned' : 'Ticket unassigned', body: summary },
      },
    });
  }

  /**
   * Tell every tenant Admin — bell and email — that a held ticket is waiting for
   * their decision. `forwardedBy` names the customer admin who passed an
   * employee's request on, so the Admin knows the client has already said yes.
   */
  private async notifyApprovalRequested(
    clientId: string,
    ticket: { id: string; ticketNumber: string; subject: string; customerCompanyId: string | null },
    templateName: string,
    raiserId: string | null,
    forwardedBy?: string | null,
  ) {
    try {
      const [raiser, company, admins] = await Promise.all([
        raiserId
          ? this.prisma.user.findUnique({ where: { id: raiserId }, select: { username: true, name: true, customerCompanyId: true } })
          : null,
        ticket.customerCompanyId
          ? this.prisma.customerCompany.findUnique({ where: { id: ticket.customerCompanyId }, select: { name: true } })
          : null,
        this.tenantAdmins(clientId),
      ]);
      // A customer reads as "bob (Globex Ltd) raised…"; an agent's company goes
      // after the subject, since it's the client the work is for, not theirs.
      const raiserName = raiser ? displayName(raiser) : 'Someone';
      const who = raiser?.customerCompanyId && company ? `${raiserName} (${company.name})` : raiserName;
      // The bell's wording (the email's is its template).
      const forWhom = !raiser?.customerCompanyId && company ? ` (${company.name})` : '';
      const forwarded = forwardedBy ? ` Approved by their company admin, ${forwardedBy}.` : '';
      await this.notifications.notifyMany(admins.map((a) => a.id), {
        clientId, type: 'TICKET_APPROVAL_REQUESTED', ticketId: ticket.id,
        title: `${templateName} awaiting your approval`,
        body: `${who} raised ${ticket.ticketNumber} · ${ticket.subject}${forWhom}.${forwarded}`,
      });
      await this.mailEach(
        clientId,
        ticket,
        admins,
        {
          event: 'TICKET_APPROVAL_REQUESTED', recipient: 'TENANT_ADMINS',
          vars: { who, templateName, forClient: !raiser?.customerCompanyId && company ? company.name : null, forwardedBy },
        },
        `the approval request for ${ticket.ticketNumber}`,
      );
    } catch (err) {
      this.logger.error('Failed to notify admins of a ticket awaiting approval', err instanceof Error ? err.stack : String(err));
    }
  }

  /**
   * An employee's request waits for their own company admin first — a bell for
   * each `CustomerAdmin` of that company. The email goes only for a template
   * that needs the provider's approval too (Change Request), as it always has;
   * the approval every other employee ticket now takes is bell-only (client
   * request). The provider hears nothing yet.
   */
  private async notifyCustomerApprovalRequested(
    clientId: string,
    ticket: { id: string; ticketNumber: string; subject: string; customerCompanyId: string | null },
    templateName: string,
    raiserId: string,
    withEmail: boolean,
  ) {
    try {
      if (!ticket.customerCompanyId) return;
      const [raiser, companyAdmins] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: raiserId }, select: { username: true, name: true } }),
        this.prisma.user.findMany({
          where: {
            clientId, customerCompanyId: ticket.customerCompanyId, isActive: true,
            userRoles: { some: { role: { name: 'CustomerAdmin' } } },
          },
          select: { id: true, username: true, name: true, email: true },
        }),
      ]);
      const who = raiser ? displayName(raiser) : 'A team member';
      await this.notifications.notifyMany(companyAdmins.map((a) => a.id), {
        clientId, type: 'TICKET_APPROVAL_REQUESTED', ticketId: ticket.id,
        title: `${templateName} awaiting your approval`,
        body: `${who} raised ${ticket.ticketNumber} · ${ticket.subject}`,
      });
      if (withEmail) {
        await this.mailEach(
          clientId,
          ticket,
          companyAdmins,
          { event: 'TICKET_COMPANY_APPROVAL_REQUESTED', recipient: 'CLIENT_ADMIN', vars: { who, templateName } },
          `the customer approval request for ${ticket.ticketNumber}`,
        );
      }
    } catch (err) {
      this.logger.error('Failed to notify the company admins of a ticket awaiting their approval', err instanceof Error ? err.stack : String(err));
    }
  }

  /**
   * Every ticket email goes through here (client request — no screen waits on
   * mail). The send is queued and this returns at once, so Save / Resolve /
   * Reopen etc. answer immediately and the emails follow seconds later. One
   * queue per service: emails go out one at a time, in the order the actions
   * happened, which also keeps a rate-limited provider happy. A failed send is
   * logged, exactly as before — it never reached the user then either. What is
   * lost: emails still waiting if the backend restarts in those seconds.
   * Recipients, wording and the separate client/provider sends are unchanged.
   */
  private mailQueue: Promise<void> = Promise.resolve();
  /**
   * The CC line of a ticket email, once per email event: a caller that mails
   * one event to several people one-by-one passes these for the first send
   * only. `helpdesk` (default on) CCs the organization's helpdesk email
   * (`Client.helpdeskEmail`); `critical` CCs the critical ticket admin
   * (`Client.criticalTicketEmail`, when `criticalTicketAlerts` is on) on an
   * email about a Critical ticket — a copy of the ticket email, never a
   * separate alert (team lead's request).
   */
  private queueMail(
    message: Parameters<MailerService['sendMail']>[0],
    clientId: string,
    opts: { helpdesk?: boolean; critical?: boolean } = {},
  ): Promise<void> {
    this.mailQueue = this.mailQueue
      .then(async () => {
        // A one email carries its own CC (everyone but the To); the helpdesk / critical copies join it.
        const extra = await this.ccFor(clientId, [message.to, message.cc].filter(Boolean).join(','), !!opts.helpdesk, !!opts.critical);
        const cc = [message.cc, extra].filter(Boolean).join(', ') || null;
        return this.mailer.sendMail(cc ? { ...message, cc } : message, clientId);
      })
      .then(
        () => undefined,
        (err) => this.logger.error(`Failed to send "${message.subject}"`, err instanceof Error ? err.stack : String(err)),
      );
    return Promise.resolve();
  }
  /** The addresses to CC, minus any already a `To:` of this send; null when none. */
  private async ccFor(clientId: string, to: string, helpdesk: boolean, critical: boolean): Promise<string | null> {
    if (!helpdesk && !critical) return null;
    try {
      const org = await this.prisma.client.findUnique({
        where: { id: clientId },
        select: { helpdeskEmail: true, criticalTicketAlerts: true, criticalTicketEmail: true },
      });
      const already = new Set(to.split(',').map((a) => a.trim().toLowerCase()));
      const cc = [
        helpdesk ? org?.helpdeskEmail : null,
        critical && org?.criticalTicketAlerts ? org.criticalTicketEmail : null,
      ]
        .map((a) => a?.trim().toLowerCase())
        .filter((a): a is string => !!a && EMAIL_RE.test(a) && !already.has(a));
      return [...new Set(cc)].join(', ') || null;
    } catch {
      return null; // a CC lookup must never cost the email itself
    }
  }

  /** Resolves once every queued email has been handed to the mail server (tests). */
  flushMail() {
    return this.mailQueue;
  }

  /** Whether a customer company has an active admin to approve its employees' tickets. */
  private async hasCustomerAdmin(clientId: string, customerCompanyId: string | null | undefined) {
    if (!customerCompanyId) return false;
    const n = await this.prisma.user.count({
      where: { clientId, customerCompanyId, isActive: true, userRoles: { some: { role: { name: 'CustomerAdmin' } } } },
    });
    return n > 0;
  }

  /** Active tenant Admins, with what an email needs. */
  private tenantAdmins(clientId: string) {
    return this.prisma.user.findMany({
      where: { clientId, isActive: true, customerCompanyId: null, userRoles: { some: { role: { name: 'Admin' } } } },
      select: { id: true, username: true, name: true, email: true },
    });
  }

  /**
   * One email per address, each sent and caught on its own — a client's address
   * never shares a `To:` with anyone else's, and one bad address can't cost the
   * others theirs. Duplicates and unusable addresses are dropped. Never throws.
   */
  private async mailEach(
    clientId: string,
    ticket: EmailTicket,
    recipients: { email: string | null; username?: string | null; name?: string | null }[],
    /** An "Other" email (`email-templates/other-email-defaults.ts`): its words are the tenant's template. */
    email: { event: string; recipient: string; variant?: string; vars?: Record<string, string | null | undefined> },
    context: string,
  ) {
    try {
      const seen = new Set<string>();
      const list = recipients.filter((r) => {
        const e = r.email?.trim().toLowerCase();
        if (!e || !EMAIL_RE.test(e) || seen.has(e)) return false;
        seen.add(e);
        return true;
      });
      if (!list.length) return;
      if (!(await this.mailer.isConfigured(clientId))) {
        this.logger.warn(`SMTP not configured — ${context} not emailed`);
        return;
      }
      // One lookup per email event: every recipient reads the same facts.
      const facts = await this.ticketEmailFacts(clientId, ticket);
      const template = await this.emailTemplates.effective(clientId, email.event, email.recipient, email.variant ?? '');
      for (const [i, r] of list.entries()) {
        const { subject, html, text } = renderTicketTemplate(this.emailTemplates, template, facts, { vars: email.vars, greetName: displayName(r) || null });
        await this
          .queueMail({ to: r.email!.trim(), subject, html, text }, clientId, { critical: i === 0 && !!facts.isCritical })
          .catch((err) => this.logger.error(`Failed to email ${context}`, err instanceof Error ? err.stack : String(err)));
      }
    } catch (err) {
      this.logger.error(`Failed to email ${context}`, err instanceof Error ? err.stack : String(err));
    }
  }

  /**
   * One of the twelve ticket events (Email Configuration). Who hears of it, and
   * whether by email, bell or both, is the tenant's `NotificationRule` rows for
   * that event — nothing here names a recipient. The call site supplies the
   * wording per role or audience (`client` / `agent` / `staff`); a recipient an
   * admin added for whom no wording was written gets a plain notice instead.
   * Bells first, then one email per address, client sends first; the helpdesk
   * address (when a row names it) is CC'd on the first, or emailed on its own
   * when nobody else is. Returns the users reached. Never throws.
   */
  private async fireEvent(clientId: string, event: NotificationEvent, ctx: EventContext): Promise<Set<string>> {
    const reached = new Set<string>();
    const t = ctx.ticket;
    try {
      const rows = await this.notificationRules.forEvent(clientId, event);
      if (!rows.length) return reached;
      const people: Partial<Record<PersonRole, NotifyPerson[]>> = {};
      for (const role of rolesNamed(rows)) {
        if (ctx.skipRoles?.includes(role)) continue;
        people[role] = ctx.people?.[role] ?? (await this.peopleFor(clientId, role, event, t));
      }
      const skip = new Set((ctx.skipUserIds ?? []).filter((x): x is string => !!x));
      if (ctx.actorId) {
        const staff = await this.prisma.user.findFirst({ where: { id: ctx.actorId, customerCompanyId: null }, select: { id: true } });
        if (staff) skip.add(ctx.actorId);
      }
      const { deliveries, helpdesk } = planDelivery(rows, people, (p) => !!p.id && skip.has(p.id));
      const pick = <T>(map: Partial<Record<PersonRole | Audience, T>> | undefined, d: Delivery) => map?.[d.role] ?? map?.[d.audience];

      for (const d of deliveries) {
        if (!d.bell || !d.person.id) continue;
        const b = pick(ctx.bell, d) ?? fallbackBell(event, `${t.ticketNumber} — ${t.subject}`, ctx.detail);
        try {
          await this.notifications.notify({ clientId, userId: d.person.id, ticketId: t.id, ...b });
          reached.add(d.person.id);
        } catch (err) {
          this.logger.error(`Failed to bell ${event} for ${t.ticketNumber}`, err instanceof Error ? err.stack : String(err));
        }
      }
      if (ctx.emailOff) return reached;

      const mails = deliveries.filter((d) => d.email && !!d.person.email && EMAIL_RE.test(d.person.email.trim())
        && !(d.person.id && ctx.emailSkipUserIds?.includes(d.person.id)));
      const helpdeskTo = helpdesk ? await this.helpdeskAddress(clientId) : null;
      if (!mails.length && !helpdeskTo) return reached;
      if (!(await this.mailer.isConfigured(clientId))) {
        this.logger.warn(`SMTP not configured — ${event} for ${t.ticketNumber} not emailed`);
        return reached;
      }
      // One lookup per event: every recipient reads the ticket as it now stands.
      const facts = await this.ticketEmailFacts(clientId, t);
      // Each recipient's email is their template for this event and situation.
      const cache = new Map<string, EmailTemplateContent>();
      const write = async (recipient: string, greetName: string | null, fallbackGreeting?: string) => {
        if (!cache.has(recipient)) cache.set(recipient, await this.emailTemplates.effective(clientId, event, recipient, ctx.variant ?? ''));
        return renderTicketTemplate(this.emailTemplates, cache.get(recipient)!, facts, {
          vars: ctx.vars, extraFacts: ctx.extraFacts, linkQuery: TICKET_LINK_QUERY[event], greetName, fallbackGreeting,
        });
      };
      // A starred event (client request): one email — the starred recipient in To, the rest on CC.
      const one = splitOneEmail(mails, await this.notificationRules.mainFor(clientId, event, rows), recipientsInOrder(rows), helpdeskTo);
      if (one) {
        const addresses = (ds: Delivery[]) => [...new Map(ds.map((d) => [d.person.email!.trim().toLowerCase(), d.person.email!.trim()])).values()];
        const to = one.helpdeskTo ? [helpdeskTo!] : addresses(one.to);
        const lower = new Set(to.map((a) => a.toLowerCase()));
        const cc = [...addresses(one.cc), ...(helpdeskTo && !one.helpdeskTo ? [helpdeskTo] : [])].filter((a) => !lower.has(a.toLowerCase()));
        const single = !one.helpdeskTo && one.to.length === 1 ? displayName(one.to[0].person) || null : null;
        const { subject, html, text } = await write(ONE_EMAIL_RECIPIENT, single, 'All');
        await this.queueMail(
          { to: to.join(', '), ...(cc.length ? { cc: [...new Set(cc)].join(', ') } : {}), subject, html, text }, clientId,
          { critical: !!facts.isCritical },
        );
        for (const d of mails) if (d.person.id) reached.add(d.person.id);
        return reached;
      }
      const seen = new Set<string>();
      let first = true;
      for (const d of mails) {
        const to = d.person.email!.trim();
        if (seen.has(to.toLowerCase())) continue;
        seen.add(to.toLowerCase());
        const { subject, html, text } = await write(d.role, displayName(d.person) || null);
        await this.queueMail(
          { to, subject, html, text }, clientId,
          { helpdesk: first && !!helpdeskTo, critical: first && !!facts.isCritical },
        );
        first = false;
        if (d.person.id) reached.add(d.person.id);
      }
      if (first && helpdeskTo) {
        const { subject, html, text } = await write('HELPDESK_EMAIL', null);
        await this.queueMail({ to: helpdeskTo, subject, html, text }, clientId, { critical: !!facts.isCritical });
      }
    } catch (err) {
      this.logger.error(`Failed to send ${event} for ${t.ticketNumber}`, err instanceof Error ? err.stack : String(err));
    }
    return reached;
  }

  /** The people one recipient role names on this ticket. */
  private async peopleFor(clientId: string, role: PersonRole, event: NotificationEvent, t: NotifyTicket): Promise<NotifyPerson[]> {
    const pick = { id: true, username: true, name: true, email: true } as const;
    switch (role) {
      case 'REQUESTOR': {
        const u = t.requestorUserId
          ? await this.prisma.user.findUnique({ where: { id: t.requestorUserId }, select: { ...pick, isActive: true } })
          : null;
        if (u?.isActive) return [{ id: u.id, email: u.email || t.requestorEmail, name: u.name ?? t.requestorName, username: u.username }];
        const email = t.requestorEmail || u?.email || null;
        return email ? [{ id: null, email, name: t.requestorName }] : [];
      }
      case 'CLIENT_ADMIN':
        return t.customerCompanyId
          ? this.prisma.user.findMany({
              where: { clientId, customerCompanyId: t.customerCompanyId, isActive: true, userRoles: { some: { role: { name: 'CustomerAdmin' } } } },
              select: pick,
            })
          : [];
      case 'ASSIGNED_AGENT':
      case 'NEW_ASSIGNED_AGENT': {
        const holders = await this.prisma.ticketTechnician.findMany({ where: { ticketId: t.id }, select: { userId: true } });
        const ids = new Set(holders.map((h) => h.userId));
        // Once it has been resolved, whoever resolved it worked it too.
        if ((event === 'TICKET_REOPENED' || event === 'TICKET_CLOSED') && t.resolvedById) ids.add(t.resolvedById);
        return ids.size
          ? this.prisma.user.findMany({ where: { id: { in: [...ids] }, isActive: true, customerCompanyId: null }, select: pick })
          : [];
      }
      case 'PREVIOUS_AGENT':
        return []; // only a reassignment knows, and it passes them in
      case 'PROJECT_MANAGER': {
        // The client product's own project manager — never the Admins in their place.
        const pmId = await this.reopenApproverFor(clientId, t);
        const pm = pmId ? await this.prisma.user.findUnique({ where: { id: pmId }, select: pick }) : null;
        return pm ? [pm] : [];
      }
      case 'TENANT_ADMINS':
        return this.tenantAdmins(clientId);
      case 'TASK_ASSIGNEE':
        return []; // only a task event knows, and it passes them in
      case 'FUNCTIONAL_AGENT':
      case 'FSD_AGENT':
      case 'DEFECT_ASSIGNEE':
        return []; // a change request's — named only by the CR events
      case 'DEVELOPER':
      case 'BUG_REPORTER':
        return []; // a bug report's — named only by the bug events
      case 'LEAVE_APPROVER':
      case 'LEAVE_EMPLOYEE':
        return []; // a leave request's — named only by the leave events
      case 'TECHNICAL_LEAD': {
        // The Organization screen's lead for this ticket's product line.
        const { lead } = await technicalLeadFor(this.prisma, clientId, t);
        return lead ? [lead] : [];
      }
    }
  }

  /**
   * The technical lead a "Technical assistance" task on this ticket goes to by
   * default (`technical-lead.ts`), or why there is none. Staff only — it feeds
   * the Add task tick.
   */
  async technicalLead(id: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    const r = await technicalLeadFor(this.prisma, clientId, ticket);
    return {
      line: r.line,
      reason: r.reason,
      lead: r.lead ? { id: r.lead.id, username: r.lead.username, name: r.lead.name } : null,
    };
  }

  /**
   * A ticket task given to someone — the Email Configuration's task events, so
   * nothing here names a recipient (client request). A task raised for
   * technical assistance fires TECHNICAL_ASSISTANCE_REQUESTED first (the
   * product's technical lead, by default); then TASK_ASSIGNED tells the
   * assignee, unless the first event already reached them. A handover fires
   * TASK_ASSIGNED alone. The actor is never told of their own action. Never throws.
   */
  async announceTask(clientId: string, ticketId: string, p: {
    taskTitle: string;
    taskCode: string;
    description?: string | null;
    assigneeUserId: string | null;
    actorId: string;
    reassigned: boolean;
    technicalAssistance: boolean;
    /** Who already got an email for this (a category's lead) — their bell stays, no second email. */
    emailSkipUserIds?: string[];
  }) {
    try {
      const ticket = await this.prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true, ticketNumber: true, subject: true, customerCompanyId: true, productId: true,
          requestorUserId: true, requestorEmail: true, requestorName: true, resolvedById: true,
        },
      });
      if (!ticket) return;
      const [assignee, actor] = await Promise.all([
        p.assigneeUserId
          ? this.prisma.user.findFirst({ where: { id: p.assigneeUserId, isActive: true }, select: { id: true, username: true, name: true, email: true } })
          : null,
        this.prisma.user.findUnique({ where: { id: p.actorId }, select: { username: true, name: true } }),
      ]);
      const n = ticket.ticketNumber;
      const label = `${n} — ${ticket.subject}`;
      const link = `/tickets/${ticketId}?tab=tasks`;
      const by = actor ? displayName(actor) : 'A colleague';
      const to = assignee ? displayName(assignee) : 'nobody yet';
      // The task's own rows in its emails (the templates name them).
      const taskFacts = {
        task: `${p.taskCode} — ${p.taskTitle}`,
        taskAssignee: assignee ? agentContact([assignee]) : 'Not assigned yet',
        taskDetails: p.description?.trim() || null,
      };
      const taskVars = { by, to, taskCode: p.taskCode, taskTitle: p.taskTitle };
      // Bells name the task by its description (client request: the description is the task's one text).
      const what = taskBellText({ description: p.description, title: p.taskTitle });
      const taskAssigneePeople = assignee ? [assignee] : [];

      let reached = new Set<string>();
      if (p.technicalAssistance) {
        reached = await this.fireEvent(clientId, 'TECHNICAL_ASSISTANCE_REQUESTED', {
          ticket, actorId: p.actorId,
          people: { TASK_ASSIGNEE: taskAssigneePeople },
          variant: 'task',
          vars: taskVars,
          extraFacts: taskFacts,
          bell: {
            agent: {
              type: 'TECHNICAL_ASSISTANCE_REQUESTED', title: 'Technical assistance requested',
              body: `"${what}" on ${label} · from ${by}`, link,
            },
          },
          detail: `technical assistance: ${p.taskTitle}`,
        });
      }
      if (!assignee || reached.has(assignee.id)) return;
      await this.fireEvent(clientId, 'TASK_ASSIGNED', {
        ticket, actorId: p.actorId,
        people: { TASK_ASSIGNEE: taskAssigneePeople },
        skipUserIds: [...reached],
        emailSkipUserIds: p.emailSkipUserIds,
        variant: p.reassigned ? 'reassigned' : 'assigned',
        vars: taskVars,
        extraFacts: taskFacts,
        bell: {
          TASK_ASSIGNEE: {
            type: 'TASK_ASSIGNED', title: p.reassigned ? 'Task reassigned to you' : 'Task assigned to you',
            body: `"${what}" on ${label}`, link,
          },
          agent: { type: 'TASK_ASSIGNED', title: 'Task assigned', body: `"${what}" on ${label} · to ${to}`, link },
        },
        detail: `task: ${p.taskTitle}`,
      });
    } catch (err) {
      this.logger.error(`Failed to announce a task on ticket ${ticketId}`, err instanceof Error ? err.stack : String(err));
    }
  }

  /**
   * Technical assistance asked for (or reopened) on a ticket: the category's
   * consultant hears of it through the Email Configuration's
   * TECHNICAL_ASSISTANCE_REQUESTED event. Never throws.
   */
  async announceTechAssistance(clientId: string, ticketId: string, p: {
    userId: string; category: string; actorId: string; note?: string | null;
  }) {
    try {
      const ticket = await this.prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true, ticketNumber: true, subject: true, customerCompanyId: true, productId: true,
          requestorUserId: true, requestorEmail: true, requestorName: true, resolvedById: true,
        },
      });
      if (!ticket) return;
      const [consultant, actor] = await Promise.all([
        this.prisma.user.findFirst({ where: { id: p.userId, isActive: true }, select: { id: true, username: true, name: true, email: true } }),
        this.prisma.user.findUnique({ where: { id: p.actorId }, select: { username: true, name: true } }),
      ]);
      if (!consultant) return;
      const n = ticket.ticketNumber;
      const by = actor ? displayName(actor) : 'A colleague';
      const what = p.note ? 'reopened' : 'requested';
      await this.fireEvent(clientId, 'TECHNICAL_ASSISTANCE_REQUESTED', {
        ticket, actorId: p.actorId,
        people: { TECHNICAL_LEAD: [consultant] },
        variant: p.note ? 'categoryReopened' : 'category',
        vars: { by, category: p.category, note: p.note },
        bell: {
          agent: {
            type: 'TECHNICAL_ASSISTANCE_REQUESTED', title: `Technical assistance ${what}`,
            body: `${p.category} on ${n} — ${ticket.subject} · from ${by}`, link: `/tickets/${ticketId}?tab=tasks`,
          },
        },
        detail: `technical assistance: ${p.category}`,
      });
    } catch (err) {
      this.logger.error(`Failed to announce technical assistance on ticket ${ticketId}`, err instanceof Error ? err.stack : String(err));
    }
  }

  /** The Organization screen's helpdesk address, when it is a usable one. */
  private async helpdeskAddress(clientId: string): Promise<string | null> {
    const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { helpdeskEmail: true } });
    const a = org?.helpdeskEmail?.trim().toLowerCase();
    return a && EMAIL_RE.test(a) ? a : null;
  }

  /**
   * The facts the client email format shows for a ticket (`ticket-email.ts`):
   * picklist *labels* rather than raw values, the tenant's date format, the
   * agent by full name. Read when the email is written, so it shows the ticket
   * as it stands after the event. Never throws — a failed lookup still sends
   * the email, with just the number and subject.
   */
  private async ticketEmailFacts(clientId: string, t: EmailTicket): Promise<TicketEmailFacts> {
    const base: TicketEmailFacts = {
      ticketId: t.id, ticketNumber: t.ticketNumber, subject: t.subject,
      portalUrl: process.env.FRONTEND_URL ?? null,
    };
    try {
      const [row, org] = await Promise.all([
        this.prisma.ticket.findUnique({
          where: { id: t.id },
          select: {
            ticketNumber: true, subject: true, description: true, priority: true, ticketStatus: true,
            ticketCategory: true, subCategory: true, department: true, requestorName: true, customerName: true,
            createdAt: true, productId: true, moduleId: true, consultantType: true,
            dueDate: true, resolvedAt: true, closedDate: true, resolution: true,
            customerCompany: { select: { name: true } },
            technicians: { select: { user: { select: { username: true, name: true, email: true, phone: true } } } },
          },
        }),
        this.prisma.client.findUnique({ where: { id: clientId }, select: { name: true, dateFormat: true, timeFormat: true, timeZone: true } }),
      ]);
      base.orgName = org?.name ?? null;
      if (!row) return base;
      const keys = ['priority', 'ticketStatus', 'ticketCategory', 'subCategory', 'department'];
      const [options, product, module] = await Promise.all([
        this.prisma.picklistOption.findMany({ where: { clientId, listKey: { in: keys } }, select: { listKey: true, value: true, label: true } }),
        row.productId ? this.prisma.product.findUnique({ where: { id: row.productId }, select: { name: true } }) : null,
        row.moduleId ? this.prisma.productModule.findUnique({ where: { id: row.moduleId }, select: { name: true } }) : null,
      ]);
      const label = (listKey: string, value: string | null | undefined) =>
        value ? (options.find((o) => o.listKey === listKey && o.value === value)?.label ?? value) : null;
      const agents = agentContact(row.technicians.map((x) => x.user));
      const track = issueTypeLabel(row.consultantType);
      const priority = label('priority', row.priority);
      const date = (d: Date | null | undefined) => formatTenantStamp(d, org);
      return {
        ...base,
        ticketNumber: row.ticketNumber,
        subject: row.subject,
        description: row.description,
        resolution: row.resolution,
        priority,
        isCritical: [row.priority, priority].some((v) => v?.trim().toLowerCase() === 'critical'),
        status: label('ticketStatus', row.ticketStatus),
        category: label('ticketCategory', row.ticketCategory),
        subCategory: label('subCategory', row.subCategory),
        department: label('department', row.department),
        client: row.customerCompany?.name ?? row.customerName ?? (org?.name ? `Internal Ticket / ${org.name}` : null),
        product: [product?.name, module?.name].filter(Boolean).join(' · ') || null,
        // The consultant group it is routed through — this platform's "support team".
        assignedTeam: [product?.name, module?.name, track].filter(Boolean).join(' · ') || null,
        createdDate: date(row.createdAt),
        dueDate: date(row.dueDate),
        resolvedDate: date(row.resolvedAt),
        closedDate: date(row.closedDate),
        requestedBy: row.requestorName,
        assignedAgent: agents || null,
      };
    } catch (err) {
      this.logger.warn(`Could not load the email details of ${t.ticketNumber}: ${err instanceof Error ? err.message : String(err)}`);
      return base;
    }
  }

  /**
   * What this viewer is allowed to see of the tenant's tickets. Its own method
   * because the export answers from the same rule — a customer downloading a
   * spreadsheet must get exactly the rows their list shows, and a second copy of
   * this clause would be the place that silently stops agreeing with it.
   */
  private async visibleTicketWhere(
    clientId: string,
    viewer: TicketViewer,
    opts: { withTeam?: boolean; withAccounts?: boolean } = {},
  ): Promise<Prisma.TicketWhereInput> {
    // A manager also sees the live tickets of everyone reporting to them,
    // directly or indirectly (client request). `withTeam: false` asks what they
    // would see without that — how a team-only viewer is told apart.
    const team = opts.withTeam !== false && !isCustomerSide(viewer) && !isAdmin(viewer)
      ? await teamIds(this.prisma, clientId, viewer.id)
      : [];
    // A project manager also sees every ticket on the client products they
    // manage — they are notified of them (the PROJECT_MANAGER recipient of the Email Configuration).
    const managed = !isCustomerSide(viewer) && !isAdmin(viewer) ? await this.managedProducts(clientId, viewer.id) : [];
    // The functional head keeps seeing the tickets they head after handing one on
    // (client request — a reassignment doesn't take the head's rights away).
    const headed = !isCustomerSide(viewer) && !isAdmin(viewer) ? await headedScopes(this.prisma, clientId, viewer.id) : [];
    // An account manager sees every live ticket of the clients they manage
    // (client request — their Overview dashboard and My Team screen).
    const accounts = opts.withAccounts !== false && !isCustomerSide(viewer) && !isAdmin(viewer)
      ? await this.managedClients(clientId, viewer.id)
      : [];
    return {
      clientId,
      ...(isCustomerAdmin(viewer)
        ? // A customer company admin sees all of their company's tickets.
          { customerCompanyId: viewer.customerCompanyId ?? '__none__' }
        : isCustomerEmployee(viewer)
        ? // An employee sees only the tickets they raised.
          { customerCompanyId: viewer.customerCompanyId ?? '__none__', requestorUserId: viewer.id }
        : isAdmin(viewer)
        ? // Admin sees everything except tickets still inside the customer's
          // own approval stage (not yet forwarded to us).
          { approvalStatus: { not: 'PENDING_CUSTOMER' } }
        : {
            OR: [
              {
                // Agents never see someone else's ticket still awaiting approval.
                approvalStatus: { in: ['NONE', 'APPROVED'] },
                OR: [
                  { technicians: { some: { userId: viewer.id } } },
                  { approvals: { some: { approverUserId: viewer.id } } },
                  // Tickets on which the viewer has an assigned task (possibly created by another agent).
                  { tasks: { some: { assigneeUserId: viewer.id } } },
                  // …and those they are the technical (secondary) consultant of.
                  { techAssistance: { some: { consultantUserId: viewer.id } } },
                ],
              },
              // …but always a ticket they raised themselves — held, approved or
              // rejected, or live with nobody on it yet (client request: an
              // agent's own internal ticket used to vanish the moment it was
              // saved, so its attachments were refused as "Ticket not found").
              { createdBy: viewer.id },
              // …and any ticket whose reopen request was put to them as the
              // client product's project manager — they have to read it to decide.
              { reopenApproverUserId: viewer.id },
              ...(managed.length
                ? [{ approvalStatus: { in: ['NONE', 'APPROVED'] }, OR: managed.map((m) => ({ customerCompanyId: m.customerCompanyId, productId: m.productId })) }]
                : []),
              ...(headed.length
                ? [{ approvalStatus: { in: ['NONE', 'APPROVED'] }, OR: headed }]
                : []),
              ...(accounts.length
                ? [{ approvalStatus: { in: ['NONE', 'APPROVED'] }, customerCompanyId: { in: accounts } }]
                : []),
              ...(team.length ? [teamTicketWhere(team)] : []),
            ],
          }),
    };
  }

  /** The ids below this viewer in the manager chain, when the ticket is one their team is on; else empty. */
  async teamOnTicket(ticketId: string, clientId: string, viewer: TicketViewer | undefined): Promise<string[]> {
    if (!viewer || isCustomerSide(viewer)) return [];
    const team = await teamIds(this.prisma, clientId, viewer.id);
    if (!team.length) return [];
    const on = await this.prisma.ticket.count({ where: { id: ticketId, clientId, AND: [teamTicketWhere(team)] } });
    return on ? team : [];
  }

  /**
   * The viewer sees this ticket only because someone below them is on it. Such a
   * viewer may read it, comment, chat and reassign within their team, nothing
   * more — `TeamViewerInterceptor` refuses every other write.
   */
  async isTeamOnlyViewer(ticketId: string, clientId: string, viewer: TicketViewer | undefined): Promise<boolean> {
    if (!viewer || isCustomerSide(viewer) || isAdmin(viewer)) return false;
    if (!(await this.teamOnTicket(ticketId, clientId, viewer)).length) return false;
    const direct = await this.visibleTicketWhere(clientId, viewer, { withTeam: false });
    return !(await this.prisma.ticket.count({ where: { AND: [direct, { id: ticketId }] } }));
  }

  /**
   * The viewer sees this ticket only as its client's account manager — read only
   * (client request): `TeamViewerInterceptor` refuses every write to it.
   */
  /** May this viewer add tasks to the ticket as one who plans its work (`plansTicket`, client request)? */
  async plansTicketTasks(ticketId: string, clientId: string, viewer: TicketViewer | undefined): Promise<boolean> {
    if (!viewer || isCustomerSide(viewer)) return false;
    const t = await this.prisma.ticket.findFirst({
      where: { id: ticketId, clientId }, select: { id: true, customerCompanyId: true, productId: true },
    });
    return !!t && plansTicket(this.prisma, clientId, t, viewer.id);
  }

  async isAccountOnlyViewer(ticketId: string, clientId: string, viewer: TicketViewer | undefined): Promise<boolean> {
    if (!viewer || isCustomerSide(viewer) || isAdmin(viewer)) return false;
    const accounts = await this.managedClients(clientId, viewer.id);
    if (!accounts.length) return false;
    if (!(await this.prisma.ticket.count({ where: { id: ticketId, clientId, customerCompanyId: { in: accounts } } }))) return false;
    const otherwise = await this.visibleTicketWhere(clientId, viewer, { withAccounts: false });
    return !(await this.prisma.ticket.count({ where: { AND: [otherwise, { id: ticketId }] } }));
  }

  /**
   * Who a manager may hand this ticket to: their own active team and themselves —
   * offered only while the ticket is unassigned or held by one of them, so a
   * manager never takes a ticket away from another team.
   */
  private async teamReassignIds(
    ticket: { id: string; technicians: { user: { id: string } }[] },
    clientId: string,
    viewer: TicketViewer | undefined,
  ): Promise<string[]> {
    const team = await this.teamOnTicket(ticket.id, clientId, viewer);
    if (!team.length || !viewer) return [];
    const mine = new Set([viewer.id, ...team]);
    if (!ticket.technicians.every((t) => mine.has(t.user.id))) return [];
    const active = await this.prisma.user.findMany({
      where: { id: { in: [...mine] }, clientId, isActive: true, customerCompanyId: null },
      select: { id: true },
    });
    return active.map((u) => u.id);
  }

  async findAll(clientId: string, viewer: TicketViewer) {
    const tickets = await this.prisma.ticket.findMany({
      // Non-admins see tickets assigned to them, plus any they've been asked to approve.
      where: await this.visibleTicketWhere(clientId, viewer),
      orderBy: { createdAt: 'desc' },
      include: {
        template: { select: { id: true, name: true, category: true } },
        technicians: {
          include: { user: { select: { id: true, username: true, name: true } } },
        },
        // Region: the ticket list's Region filter (the client's own free text).
        customerCompany: { select: { id: true, name: true, region: true } },
      },
    });
    // `managedByMe`: the viewer is the project manager of this ticket's client
    // product — the list then offers them its assign menu, as it does an Admin.
    const managed = !isCustomerSide(viewer) && !isAdmin(viewer) ? await this.managedProducts(clientId, viewer.id) : [];
    const keys = new Set(managed.map((m) => `${m.customerCompanyId}|${m.productId}`));
    // `headedByMe`: with technical assistance on, the viewer is the ticket's
    // functional head — the list offers them its assign menu (their consultants only).
    const headed = !isCustomerSide(viewer) && !isAdmin(viewer) && (await techAssistanceEnabled(this.prisma, clientId))
      ? await headedScopes(this.prisma, clientId, viewer.id)
      : [];
    const headsIt = (t: { customerCompanyId: string | null; productId: string | null; moduleId: string | null }) =>
      !!t.productId && headed.some((h) => h.customerCompanyId === t.customerCompanyId && h.productId === t.productId
        && (!h.moduleId || h.moduleId === t.moduleId));
    // The technical (secondary) consultants, so their "My tickets" includes them.
    const assistance = await this.prisma.ticketTechAssistance.findMany({
      where: { ticket: { clientId } },
      select: { ticketId: true, consultantUserId: true },
    });
    const secondary = new Map<string, string[]>();
    for (const a of assistance) secondary.set(a.ticketId, [...(secondary.get(a.ticketId) ?? []), a.consultantUserId]);
    // `teamTicket`: someone below the viewer holds it or has a task on it — the
    // list's My team tab, and its assign menu when the holder is theirs.
    const team = isCustomerSide(viewer) ? [] : await teamIds(this.prisma, clientId, viewer.id);
    const mine = new Set(team);
    const taskTickets = team.length
      ? new Set((await this.prisma.ticketTask.findMany({
          where: { assigneeUserId: { in: team }, ticket: { clientId } },
          select: { ticketId: true },
        })).map((t) => t.ticketId))
      : new Set<string>();
    const onTeam = (t: (typeof tickets)[number]) =>
      ['NONE', 'APPROVED'].includes(t.approvalStatus)
      && (t.technicians.some((x) => mine.has(x.user.id)) || taskTickets.has(t.id));
    // Product names, for the dashboard's Product filter (`productId` is a plain id).
    const productIds = [...new Set(tickets.map((t) => t.productId).filter((id): id is string => !!id))];
    const productNames = new Map(productIds.length
      ? (await this.prisma.product.findMany({ where: { id: { in: productIds }, clientId }, select: { id: true, name: true } }))
          .map((p) => [p.id, p.name] as const)
      : []);
    // A module change request waiting (`moduleChangePending`), and whether this
    // viewer decides it (`decidesModuleChange`) — the Awaiting approval tab.
    const pendingModule = new Set((await this.prisma.ticketModuleChangeRequest.findMany({
      where: { clientId, status: 'PENDING', ticketId: { in: tickets.map((t) => t.id) } },
      select: { ticketId: true },
    })).map((r) => r.ticketId));
    const accounts = new Set(!isCustomerSide(viewer) && !isAdmin(viewer) ? await this.managedClients(clientId, viewer.id) : []);
    const decidesModule = (t: (typeof tickets)[number]) =>
      pendingModule.has(t.id) && !isCustomerSide(viewer) && (isAdmin(viewer)
        || (!!t.customerCompanyId && accounts.has(t.customerCompanyId))
        || (!!t.customerCompanyId && !!t.productId && keys.has(`${t.customerCompanyId}|${t.productId}`)));
    return tickets.map((t) => ({
      ...t,
      productName: t.productId ? productNames.get(t.productId) ?? null : null,
      moduleChangePending: pendingModule.has(t.id),
      decidesModuleChange: decidesModule(t),
      teamTicket: onTeam(t),
      teamManaged: onTeam(t) && t.technicians.every((x) => mine.has(x.user.id) || x.user.id === viewer.id),
      secondaryConsultantIds: isCustomerSide(viewer) ? [] : secondary.get(t.id) ?? [],
      managedByMe: !!t.customerCompanyId && !!t.productId && keys.has(`${t.customerCompanyId}|${t.productId}`),
      headedByMe: headsIt(t),
    }));
  }

  /**
   * The viewer's tickets as a spreadsheet.
   *
   * `ids` is what the list screen is currently showing — the month, view, filters
   * and sort it has already applied client-side — so the download is the table
   * the user is looking at rather than everything they could see. It is a filter,
   * never a widening: the rows are still fetched through `visibleTicketWhere`,
   * so an id the viewer may not see simply doesn't come back. Omitted, the export
   * is everything visible to them.
   *
   * Export only: there is no ticket import. A ticket is built from a Template,
   * passes the approval gate and is routed to a consultant on creation, and a
   * spreadsheet row cannot stand in for any of that.
   */
  /** The New Ticket form's fields as a blank sheet, with an Instructions tab. */
  importTemplate() {
    return importTemplate('Tickets', TICKET_IMPORT_COLUMNS, TICKET_IMPORT_NOTES);
  }

  /**
   * Carries SSP's open tickets over from its "Ticket Pending Report" (client
   * request): one ticket per Ticket No — SSP repeats a ticket once per module —
   * each added through `create` as the Admin who imports it, on the default
   * template, keeping SSP's number, date and status, its Committed Date as the
   * due date, and announced to nobody. The client must match; an employee or a
   * module that matches nothing is left blank and noted, the ticket still saved
   * (the consultant list arrives later). Rows run serially and answer in the
   * per-row account.
   */
  async importSheet(clientId: string, viewer: TicketViewer, file?: Express.Multer.File): Promise<ImportResult> {
    const records = readSheet(file, undefined, MAX_TICKET_IMPORT_ROWS);
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [], notes: [] };
    const col = (h: string) => TICKET_IMPORT_COLUMNS.find((c) => c.header === h)!;
    const lower = (s: string) => s.trim().toLowerCase();
    const loose = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

    // Rows of one ticket (one per module) become one: the first row carries it.
    type Row = {
      line: number; customer: string; ticketNumber: string; dateCell: unknown; dueCell: unknown;
      status: string; employee: string; product: string; modules: string[]; description: string;
    };
    const tickets = new Map<string, Row>();
    for (const [i, record] of records.entries()) {
      if (!Object.values(record).some((v) => asText(v))) continue;
      const read = rowReader(record);
      const cell = (h: string) => asText(read(col(h)));
      const ticketNumber = cell('Ticket No');
      const module = cell('Module');
      const key = lower(ticketNumber);
      const seen = ticketNumber ? tickets.get(key) : undefined;
      if (seen) {
        if (module && !seen.modules.some((m) => lower(m) === lower(module))) seen.modules.push(module);
        continue;
      }
      tickets.set(ticketNumber ? key : `#${i}`, {
        line: i + 2, customer: cell('Customer'), ticketNumber, dateCell: read(col('Ticket Date')),
        dueCell: read(col('Committed Date')), status: cell('Ticket Status'), employee: cell('Employee'),
        product: cell('Product'), modules: module ? [module] : [], description: asText(read(col('Ticket Description'))),
      });
    }

    const templates = await this.prisma.template.findMany({
      where: { clientId, isActive: true },
      select: { id: true, name: true },
      orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }],
    });
    const template = templates[0];
    const products = await this.prisma.product.findMany({
      where: { clientId, isActive: true },
      select: { id: true, name: true, code: true, modules: { select: { id: true, name: true } } },
    });
    const findClient = await sspClientMatcher(this.prisma, clientId);
    const findStaff = await staffMatcher(this.prisma, clientId);
    // Carried over from the old system: its dates are read on the organization's clock.
    const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { timeZone: true } });
    const timeZone = org?.timeZone || 'Asia/Kolkata';
    const statuses = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: 'ticketStatus', isActive: true },
      orderBy: { sortOrder: 'asc' },
      select: { value: true, label: true },
    });
    const unmatchedStaff = new Set<string>();
    // One note per distinct problem, naming its tickets — not one per ticket.
    const grouped = new Map<string, { row: number; tickets: string[] }>();
    const techOn = await techAssistanceEnabled(this.prisma, clientId);

    for (const t of tickets.values()) {
      try {
        if (!template) throw new BadRequestException('There is no active ticket template');
        if (!t.ticketNumber) throw new BadRequestException('Ticket No is required');
        // TCK- numbers are handed out by this system's own sequence; one
        // imported ahead of it would collide with a later ticket.
        if (/^tck-/i.test(t.ticketNumber)) throw new BadRequestException(`Ticket No ${t.ticketNumber}: numbers starting TCK- are kept for this system's own tickets`);
        const taken = await this.prisma.ticket.findFirst({
          where: { clientId, ticketNumber: { equals: t.ticketNumber, mode: 'insensitive' } },
          select: { id: true },
        });
        if (taken) throw new BadRequestException(`Ticket No ${t.ticketNumber} already exists`);

        if (!t.customer) throw new BadRequestException('Customer is required');
        const company = findClient(t.ticketNumber, t.customer);
        if ('problem' in company) throw new BadRequestException(`Customer: ${company.problem}`);

        const ticketDate = importTicketDate(t.dateCell, timeZone, 'Ticket Date');
        if (!ticketDate) throw new BadRequestException('Ticket Date is required');
        const dueDate = importDueDate(t.dueCell, timeZone, 'Committed Date');

        if (!t.status) throw new BadRequestException('Ticket Status is required');
        const want = importStatusLabel(t.status);
        const status = statuses.find((o) => lower(o.label) === want || lower(o.value) === want);
        if (!status) throw new BadRequestException(`Ticket Status: "${t.status}" is not one of ${statuses.map((o) => o.label).join(', ')}`);
        // Finishing a ticket needs its tasks, time and resolution notes —
        // none of which a sheet row carries — so it isn't done by import. The
        // one exception is Resolved (SSP's "Solution Provided", client request):
        // it comes in resolved from now, with a note saying where the solution was.
        const resolvedByImport = lower(status.label) === 'resolved';
        // An SSP ticket waiting on SAP comes in as it stands — final, with its note.
        if (FINISHING_STATUS_LABELS.includes(lower(status.label)) && !resolvedByImport && lower(status.label) !== AWAITING_SAP_STATUS) {
          throw new BadRequestException(`Ticket Status: ${status.label} tickets can't be imported`);
        }

        if (!t.product) throw new BadRequestException('Product is required');
        // By name or code, loosely; SSP also writes a product as "SAP <code>" (SAP B1).
        const productHits = products.filter((p) => [loose(p.name), loose(p.code ?? '')].filter(Boolean)
          .some((k) => k === loose(t.product) || `sap${k}` === loose(t.product)));
        if (!productHits.length) throw new BadRequestException(`Product "${t.product}" is not an active product — rename it in the sheet to one of ours`);
        if (productHits.length > 1) throw new BadRequestException(`More than one product matches "${t.product}" — use its code`);
        const product = productHits[0];

        const notes: string[] = [];
        // By name, loosely, or by the code our module's name leads with ("SD" → "SD (Sales)").
        const leading = (name: string) => loose(name.split(/[\s(/-]/)[0] ?? '');
        const module = t.modules
          .map((m) => product.modules.find((pm) => loose(pm.name) === loose(m))
            ?? product.modules.find((pm) => leading(pm.name) === loose(m)))
          .find(Boolean);
        if (t.modules.length && !module) {
          notes.push(`module ${t.modules.map((m) => `"${m}"`).join(', ')} is not a module of ${product.name} — left blank`);
        } else if (module && t.modules.length > 1) {
          notes.push(`SSP lists modules ${t.modules.join(', ')} — a ticket holds one, ${module.name} kept`);
        }

        let agentId: string | undefined;
        if (t.employee) {
          const m = findStaff(t.employee);
          if (m.id) agentId = m.id;
          else unmatchedStaff.add(t.employee);
        }
        // With technical assistance on, a ticket's agent must be one of the
        // product's functional consultants (`create` refuses anyone else) — an
        // SSP employee who isn't leaves the ticket unassigned rather than lost.
        if (agentId && techOn) {
          const team = await functionalTeam(this.prisma, clientId, {
            customerCompanyId: company.id, productId: product.id, moduleId: module?.id ?? null,
          });
          if (!team.includes(agentId)) {
            notes.push(`${t.employee} is not a functional consultant of ${company.name} for ${product.name} — left unassigned`);
            agentId = undefined;
          }
        }

        const description = t.description;
        const firstLine = description.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
        await this.create({
          templateId: template.id,
          customerCompanyId: company.id,
          customerName: company.name,
          productId: product.id,
          moduleId: module?.id,
          subject: firstLine.length > 150 ? `${firstLine.slice(0, 150)}…` : firstLine || undefined,
          description: description || undefined,
          technicianUserIds: agentId ? [agentId] : undefined,
          dueDate: dueDate?.toISOString(),
          expectedResolutionDate: dueDate?.toISOString(),
        } as CreateTicketDto, clientId, viewer.id, viewer, {
          silent: true,
          ticketNumber: t.ticketNumber,
          createdAt: ticketDate,
          ticketStatus: status.value,
          pausesSla: SLA_PAUSING_STATUSES.includes(lower(status.label)),
          ...(lower(status.label) === AWAITING_SAP_STATUS && { sapNote: `Imported from SSP — ${t.status}` }),
          ...(resolvedByImport && { resolution: 'Solution provided in SSP (the previous system) — imported as Resolved.' }),
        });
        result.created += 1;
        for (const n of notes) {
          const seen = grouped.get(n);
          if (seen) seen.tickets.push(t.ticketNumber);
          else grouped.set(n, { row: t.line, tickets: [t.ticketNumber] });
        }
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: t.line, message: errorText(e) });
      }
    }
    for (const [message, { row, tickets: nums }] of grouped) {
      const list = `${nums.slice(0, 5).join(', ')}${nums.length > 5 ? `, +${nums.length - 5} more` : ''}`;
      result.notes!.push({ row, message: `${message[0].toUpperCase()}${message.slice(1)} (${nums.length} ticket${nums.length === 1 ? '' : 's'}: ${list}).` });
    }
    if (unmatchedStaff.size) {
      const names = [...unmatchedStaff].sort();
      result.notes!.push({
        message: `${names.length} SSP employee name(s) match no active staff user yet — those tickets were saved unassigned: ${names.slice(0, 15).join(', ')}${names.length > 15 ? `, +${names.length - 15} more` : ''}.`,
      });
    }
    return result;
  }

  async exportSheet(clientId: string, viewer: TicketViewer, ids?: string[]) {
    const where = await this.visibleTicketWhere(clientId, viewer);
    const tickets = await this.prisma.ticket.findMany({
      where: ids?.length ? { AND: [where, { id: { in: ids } }] } : where,
      orderBy: { createdAt: 'desc' },
      include: {
        template: { select: { name: true } },
        technicians: { include: { user: { select: { username: true, name: true } } } },
        customerCompany: { select: { name: true, region: true } },
      },
    });

    const ticketIds = tickets.map((t) => t.id);
    const productIds = [...new Set(tickets.map((t) => t.productId).filter((x): x is string => !!x))];
    const moduleIds = [...new Set(tickets.map((t) => t.moduleId).filter((x): x is string => !!x))];

    // Ticket carries no relation to Product/ProductModule (findOne looks them up
    // the same way), and the labels are the tenant's own picklist rows — so five
    // batched reads, never one per row.
    const [products, modules, statusOpts, priorityOpts, booked, openTasks] = await Promise.all([
      productIds.length
        ? this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true } })
        : [],
      moduleIds.length
        ? this.prisma.productModule.findMany({ where: { id: { in: moduleIds } }, select: { id: true, name: true } })
        : [],
      this.prisma.picklistOption.findMany({
        where: { clientId, listKey: 'ticketStatus' },
        select: { value: true, label: true },
      }),
      this.prisma.picklistOption.findMany({
        where: { clientId, listKey: 'priority' },
        select: { value: true, label: true },
      }),
      // The booked worklog total — the one figure every ticket screen quotes.
      ticketIds.length
        ? this.prisma.ticketWorklog.groupBy({
            by: ['ticketId'],
            where: { ticketId: { in: ticketIds } },
            _sum: { hours: true },
          })
        : [],
      ticketIds.length
        ? this.prisma.ticketTask.groupBy({
            by: ['ticketId'],
            where: { ticketId: { in: ticketIds }, status: { notIn: SETTLED_TASK_STATUSES } },
            _count: { _all: true },
          })
        : [],
    ]);

    const providerName = (await this.prisma.client.findUnique({ where: { id: clientId }, select: { name: true } }))?.name ?? null;
    const nameById = (rows: { id: string; name: string }[]) => new Map(rows.map((r) => [r.id, r.name]));
    const labelOf = (rows: { value: string; label: string | null }[]) =>
      new Map(rows.map((r) => [r.value, (r.label ?? r.value).trim()]));

    const productNames = nameById(products);
    const moduleNames = nameById(modules);
    const statusLabels = labelOf(statusOpts);
    const priorityLabels = labelOf(priorityOpts);
    const hoursByTicket = new Map(booked.map((b) => [b.ticketId, Number(b._sum.hours ?? 0)]));
    const openByTicket = new Map(openTasks.map((t) => [t.ticketId, t._count._all]));

    const rows: TicketSheetRow[] = tickets.map((t) => ({
      ticketNumber: t.ticketNumber,
      subject: t.subject,
      description: t.description,
      // A status or priority whose picklist row was renamed or retired still
      // reads as whatever the ticket stored, rather than coming back blank.
      status: statusLabels.get(t.ticketStatus) ?? t.ticketStatus,
      priority: t.priority ? priorityLabels.get(t.priority) ?? t.priority : '',
      templateName: t.template?.name ?? '',
      ticketCategory: t.ticketCategory,
      subCategory: t.subCategory,
      requestorName: t.requestorName,
      requestorEmail: t.requestorEmail,
      requestorContact: t.requestorContact,
      department: t.department,
      // An internal ticket reads "Internal Ticket / <provider>", as on every screen.
      customerCompanyName: t.customerCompany?.name ?? t.customerName ?? (providerName ? `Internal Ticket / ${providerName}` : 'Internal Ticket'),
      region: t.customerCompany?.region ?? null,
      productName: t.productId ? productNames.get(t.productId) ?? '' : '',
      moduleName: t.moduleId ? moduleNames.get(t.moduleId) ?? '' : '',
      consultantType: issueTypeLabel(t.consultantType),
      // A ticket holds at most one agent; joined anyway so a legacy row that
      // still carries two is reported rather than half-shown.
      assignedTo: t.technicians.map((x) => displayName(x.user)).join('; ') || 'Unassigned',
      approvalStatus: t.approvalStatus,
      hoursSpent: hoursByTicket.get(t.id) ?? 0,
      openTaskCount: openByTicket.get(t.id) ?? 0,
      reopenedCount: t.reopenedCount,
      slaHours: t.slaHours,
      createdAt: t.createdAt,
      dueDate: t.dueDate,
      firstResponseAt: t.firstResponseAt,
      resolvedAt: t.resolvedAt,
      acknowledgedAt: t.acknowledgedAt,
      closedDate: t.closedDate,
      resolution: t.resolution,
    }));

    return buildSheet('Tickets', TICKET_COLUMNS, rows, await tenantDateFormat(this.prisma, clientId));
  }

  async findOne(id: string, clientId: string, viewer?: TicketViewer) {
    const ticket = await this.prisma.ticket.findFirst({
      where: { id, clientId },
      include: {
        template: { include: { fields: { orderBy: { sortOrder: 'asc' } } } },
        technicians: {
          include: { user: { select: { id: true, username: true, name: true } } },
        },
        attachments: true,
        customerCompany: { select: { id: true, name: true } },
        project: { select: { id: true, name: true, projectNumber: true } },
      },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    // Enrich with SAP product/module names for display (scalar IDs → names).
    // The people on a reopen request, by name, for the banners — one batched read.
    const reopenPeopleIds = [ticket.reopenRequestedById, ticket.reopenApproverUserId, ticket.reopenDecidedById]
      .filter((x): x is string => !!x);
    const [product, module, reopenedBy, reopenWindow, autoClose, worklogTotal, openTasks, raisedBy, rejectedBy, reopenPeople] = await Promise.all([
      ticket.productId ? this.prisma.product.findUnique({ where: { id: ticket.productId }, select: { name: true, code: true } }) : null,
      ticket.moduleId ? this.prisma.productModule.findUnique({ where: { id: ticket.moduleId }, select: { name: true } }) : null,
      // Who sent it back — staff see the name on the reopen notice; the client
      // gets neutral wording, since they already know it was them.
      ticket.reopenedById
        ? this.prisma.user.findUnique({ where: { id: ticket.reopenedById }, select: { username: true, name: true } })
        : null,
      this.reopenWindow(clientId, ticket.resolvedAt, ticket.reopenedCount),
      this.autoCloseWindow(clientId, ticket),
      // Total time on the ticket, and what still blocks resolving it. Both are on
      // the ticket itself rather than left to the worklog/task endpoints so a
      // customer — who may not call either — still sees the hours their contract
      // is being charged, on an open ticket and a closed one alike.
      this.prisma.ticketWorklog.aggregate({ where: { ticketId: id }, _sum: { hours: true } }),
      this.prisma.ticketTask.count({
        where: { ticketId: id, status: { notIn: TICKET_READY_TASK_STATUSES } },
      }),
      // Who asked and who refused, for the approval bars — only a ticket that
      // went through approval needs either.
      ticket.approvalStatus !== 'NONE' && ticket.createdBy
        ? this.prisma.user.findUnique({ where: { id: ticket.createdBy }, select: { username: true, name: true, customerCompanyId: true } })
        : null,
      ticket.rejectedById
        ? this.prisma.user.findUnique({ where: { id: ticket.rejectedById }, select: { username: true, name: true } })
        : null,
      reopenPeopleIds.length
        ? this.prisma.user.findMany({ where: { id: { in: reopenPeopleIds } }, select: { id: true, username: true, name: true } })
        : Promise.resolve([] as { id: string; username: string; name: string | null }[]),
    ]);
    const personName = (uid: string | null) => {
      const u = uid ? reopenPeople.find((p) => p.id === uid) : null;
      return u ? displayName(u) : null;
    };
    // Whether this viewer may move the ticket to Resolved / Rejected / Duplicate /
    // Closed — the screen toasts on the pick with `finishMessage` (same rule as
    // `assertMayFinish`). Only staff work a ticket's status.
    const finish = viewer && !viewer.customerCompanyId && ticket.customerCompanyId
      ? await mayFinishTicket(this.prisma, clientId, ticket, viewer)
      : { allowed: true, closers: [] };
    // The CR this ticket was registered as in Change Management — the Details
    // tab's "Open in Change Management" link. Staff only: that screen is theirs.
    // Every task and technical assistance request, settled or not — any one bars Duplicate.
    const [allTasks, techRequests, unacknowledgedTasks] = await Promise.all([
      this.prisma.ticketTask.count({ where: { ticketId: id } }),
      this.prisma.ticketTechAssistance.count({ where: { ticketId: id } }),
      // Tasks the ticket side has not acknowledged yet — they block resolving too.
      this.prisma.ticketTask.count({ where: { ticketId: id, acknowledgedAt: null } }),
    ]);
    const linkedChangeRequest = viewer && !isCustomerSide(viewer)
      ? await this.prisma.changeRequest.findFirst({ where: { ticketId: id, clientId }, select: { id: true, crNumber: true } })
      : null;
    Object.assign(ticket, {
      linkedChangeRequest,
      // Whether this viewer may change Status / Priority (same rule as `update`).
      mayEditPanel: await this.mayEditPanel(ticket, clientId, viewer),
      // The viewer is on the technical team: every section but Tasks, Conversation,
      // Approvals and Comments is read-only to them (same rule as `assertNotTechTeam`).
      techTeamViewer: await this.isTechTeamViewer(ticket, clientId, viewer),
      // Seen only through the manager chain: read, comment, chat and (below) reassign.
      teamViewer: await this.isTeamOnlyViewer(id, clientId, viewer),
      // Seen only as the client's account manager: read only.
      accountViewer: await this.isAccountOnlyViewer(id, clientId, viewer),
      // Plans this ticket's work — may add its tasks though they hold none of it (client request).
      plansTasks: await this.plansTicketTasks(id, clientId, viewer),
      teamReassign: !!(await this.teamReassignIds(ticket, clientId, viewer)).length,
      // A technical task makes the Resolution tab's time optional (as `assertTimeLogged`).
      hasTechnicalTask: await this.hasTechnicalTask(id),
      mayFinish: finish.allowed,
      finishMessage: finish.allowed ? null : closersMessage(finish.closers),
      // A tech lead the client ticked as a closer: may finish the ticket (finishing
      // statuses and the Resolve box) though the rest of it stays read-only to them.
      // Rejected / Duplicate are not offered once it has ever been resolved.
      everResolved: await this.everResolved(ticket),
      duplicateOf: ticket.duplicateOfId
        ? await this.prisma.ticket.findFirst({ where: { id: ticket.duplicateOfId, clientId }, select: { id: true, ticketNumber: true, subject: true } })
        : null,
      techLeadFinisher: !!viewer && !isCustomerSide(viewer) && !(await this.mayEditPanel(ticket, clientId, viewer))
        && (await isTickedTechLead(this.prisma, clientId, ticket, viewer.id)),
      productName: product?.name ?? null,
      productCode: product?.code ?? null,
      moduleName: module?.name ?? null,
      reopenedByName: reopenedBy ? displayName(reopenedBy) : null,
      // Reopen window — the screen shows the deadline, hides the button past it
      // and points the user at a new ticket instead. Same helper `reopen()` uses.
      // Whether *this* viewer may reopen is a separate rule the screen applies:
      // only the client's own people can, never provider staff.
      reopenWindowDays: reopenWindow.windowDays,
      reopenDeadline: reopenWindow.reopenDeadline,
      reopenWindowOpen: reopenWindow.windowOpen,
      // The tenant's cap on reopens and whether this ticket has used it up — the
      // screen swaps the button for "Create new ticket" the same way.
      maxReopens: reopenWindow.maxReopens,
      reopenLimitReached: reopenWindow.limitReached,
      // When this resolution closes itself if nobody acknowledges it. Null on
      // anything that isn't a client ticket waiting for sign-off, so the banner
      // can render the line off its presence alone.
      autoCloseDays: autoClose.days,
      autoCloseAt: autoClose.at,
      // Σ worklog hours — the same figure the Tasks tab's time list totals and the customer's
      // support-hours pool is charged, so every surface quotes one number.
      totalHoursSpent: Number(worklogTotal._sum.hours ?? 0),
      // Estimated hours — what a ticket raised since estimates exist charges the
      // client's pool. A number here (Decimal on the model), with who set it.
      estimatedHours: ticket.estimatedHours == null ? null : Number(ticket.estimatedHours),
      estimatedByName: ticket.estimatedById
        ? await this.prisma.user.findUnique({ where: { id: ticket.estimatedById }, select: { username: true, name: true } })
            .then((u) => (u ? displayName(u) : null))
        : null,
      openTaskCount: openTasks,
      unacknowledgedTaskCount: unacknowledgedTasks,
      taskCount: allTasks + techRequests,
      raisedByName: raisedBy ? displayName(raisedBy) : null,
      raisedByCustomer: !!raisedBy?.customerCompanyId,
      rejectedByName: rejectedBy ? displayName(rejectedBy) : null,
      reopenRequestedByName: personName(ticket.reopenRequestedById),
      // Null with a request pending = no project manager was set, so the Admins decide.
      reopenApproverName: personName(ticket.reopenApproverUserId),
      reopenDecidedByName: personName(ticket.reopenDecidedById),
      // Whether *this* viewer may decide the pending request — the screen shows
      // the approval card off it. Same rule `assertMayDecideReopen` enforces.
      canDecideReopen:
        ticket.reopenRequestStatus === 'PENDING' && !!viewer &&
        (isAdmin(viewer) || ticket.reopenApproverUserId === viewer.id),
    });
    // Customer side: must be the same company; an employee is further limited to
    // the tickets they raised, while the company admin sees all of them.
    if (viewer && isCustomerSide(viewer)) {
      const sameCompany =
        !!viewer.customerCompanyId && ticket.customerCompanyId === viewer.customerCompanyId;
      if (!sameCompany) throw new NotFoundException('Ticket not found');
      if (isCustomerEmployee(viewer) && ticket.requestorUserId !== viewer.id) {
        throw new NotFoundException('Ticket not found');
      }
      return ticket;
    }
    // A non-admin can access a ticket they're assigned to, a named approver on,
    // one where they have an assigned task (possibly created by another agent),
    // or a ticket they raised themselves (see `visibleTicketWhere`).
    const ownRequest = !!viewer && ticket.createdBy === viewer.id;
    const reopenApprover = !!viewer && ticket.reopenApproverUserId === viewer.id;
    if (viewer && !isAdmin(viewer) && !ownRequest && !reopenApprover && !ticket.technicians.some((t) => t.user.id === viewer.id)) {
      const [isApprover, isTaskAssignee, isProjectManager, isTechConsultant, isFunctionalHead, isTeamManager, isAccountManager] = await Promise.all([
        this.prisma.ticketApproval.findFirst({
          where: { ticketId: id, approverUserId: viewer.id },
          select: { id: true },
        }),
        this.prisma.ticketTask.findFirst({
          where: { ticketId: id, assigneeUserId: viewer.id },
          select: { id: true },
        }),
        // The client product's project manager (same rule as `visibleTicketWhere`).
        ticket.customerCompanyId && ticket.productId && ['NONE', 'APPROVED'].includes(ticket.approvalStatus)
          ? this.prisma.customerCompanyProduct.findFirst({
              where: { customerCompanyId: ticket.customerCompanyId, productId: ticket.productId, productManagerId: viewer.id },
              select: { id: true },
            })
          : null,
        this.prisma.ticketTechAssistance.findFirst({ where: { ticketId: id, consultantUserId: viewer.id }, select: { id: true } }),
        // The ticket's functional head, on a live ticket (same rule as `visibleTicketWhere`).
        ['NONE', 'APPROVED'].includes(ticket.approvalStatus)
          ? functionalHead(this.prisma, clientId, ticket).then((h) => h === viewer.id)
          : false,
        // Someone reporting to the viewer is on it (same rule as `visibleTicketWhere`).
        this.teamOnTicket(id, clientId, viewer).then((team) => team.length > 0),
        // The client's account manager, on a live ticket (same rule as `visibleTicketWhere`).
        ticket.customerCompanyId && ['NONE', 'APPROVED'].includes(ticket.approvalStatus)
          ? this.prisma.customerCompany.findFirst({
              where: { id: ticket.customerCompanyId, clientId, accountManagerId: viewer.id },
              select: { id: true },
            })
          : null,
      ]);
      if (!isApprover && !isTaskAssignee && !isProjectManager && !isTechConsultant && !isFunctionalHead && !isTeamManager && !isAccountManager) {
        throw new NotFoundException('Ticket not found');
      }
    }
    return ticket;
  }

  /**
   * Nobody works on a ticket still waiting for approval, or one refused it —
   * the person who raised it can follow it, but it is not yet (or never) real
   * work. Approving is what opens it; comments stay open throughout.
   */
  /**
   * The ticket's technical team — a category's lead or anyone holding or raising
   * a technical task on it — who is not also its functional side or an Admin.
   * They work the ticket from Tasks, Conversation, Approvals and Comments only
   * (client request): every other section is read-only to them.
   */
  private async isTechTeamViewer(
    ticket: { id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    clientId: string,
    viewer: TicketViewer | undefined,
  ): Promise<boolean> {
    if (!viewer || isCustomerSide(viewer) || isAdmin(viewer)) return false;
    // Anyone here only for a task — a functional task's assignee as much as the
    // technical team (client request: one hierarchy) — works the ticket from its
    // Tasks, Conversation, Approvals and Comments, never its status or resolution.
    const [leads, holds] = await Promise.all([
      this.prisma.ticketTechAssistance.findFirst({ where: { ticketId: ticket.id, consultantUserId: viewer.id }, select: { id: true } }),
      this.prisma.ticketTask.findFirst({
        where: {
          ticketId: ticket.id,
          OR: [
            { assigneeUserId: viewer.id },
            { createdBy: viewer.id, OR: [{ technicalAssistance: true }, { techAssistanceId: { not: null } }] },
          ],
        },
        select: { id: true },
      }),
    ]);
    if (!leads && !holds) return false;
    if (await isFunctionalOwner(this.prisma, clientId, ticket, viewer.id)) return false;
    // The client product's project manager keeps the ticket's controls.
    const managed = ticket.customerCompanyId && ticket.productId
      ? (await this.managedProducts(clientId, viewer.id))
        .some((m) => m.customerCompanyId === ticket.customerCompanyId && m.productId === ticket.productId)
      : false;
    return !managed;
  }

  /**
   * Resolving the ticket — and the resolution box's notes and time that feed it —
   * belongs to the same three as its status and priority (client request): an
   * Admin, the ticket's functional lead and the agent it is assigned to.
   */
  private async assertMayResolve(
    ticket: { id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    clientId: string,
    viewer: TicketViewer,
  ) {
    if (!(await this.mayEditPanel(ticket, clientId, viewer))
      && !(await isTickedTechLead(this.prisma, clientId, ticket, viewer.id))) {
      throw new ForbiddenException("Only the ticket's agent, its functional lead or an Admin can resolve this ticket");
    }
  }

  private async assertNotTechTeam(
    ticket: { id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    clientId: string,
    viewer: TicketViewer | undefined,
  ) {
    if (await this.isTechTeamViewer(ticket, clientId, viewer)) {
      throw new ForbiddenException('You are on this ticket for a task — work it from its Tasks, Conversation, Approvals and Comments');
    }
  }

  /** Admin, the ticket's agent now, or its functional head — who may change status and priority. */
  private async mayEditPanel(
    ticket: { id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    clientId: string,
    viewer: TicketViewer | undefined,
  ): Promise<boolean> {
    if (!viewer || isCustomerSide(viewer)) return false;
    if (isAdmin(viewer)) return true;
    return isFunctionalOwner(this.prisma, clientId, ticket, viewer.id);
  }

  assertNotHeld(ticket: { approvalStatus: string }) {
    if (ticket.approvalStatus === 'PENDING' || ticket.approvalStatus === 'PENDING_CUSTOMER') {
      throw new BadRequestException('This ticket is awaiting approval and cannot be worked on yet');
    }
    if (ticket.approvalStatus === 'REJECTED') {
      throw new BadRequestException('This ticket request was rejected and cannot be worked on');
    }
  }

  /**
   * No new work on a settled ticket: once its status reads Resolved or Closed,
   * tasks can't be added until it is reopened. Read off the live status (like
   * the SLA card), not the `resolvedAt` stamp — a reopen moves the status back
   * to the first open one, which is what unlocks it.
   */
  async assertTicketOpen(ticket: { ticketStatus: string }, clientId: string, action = 'adding tasks') {
    const label = await this.statusLabel(clientId, ticket.ticketStatus);
    if (label === 'resolved' || label === 'closed') {
      throw new BadRequestException(`This ticket is ${label} — reopen it before ${action}`);
    }
    if (FINAL_STATUS_LABELS.includes(label)) {
      throw new BadRequestException(`This ticket is ${await this.statusDisplay(clientId, ticket.ticketStatus)} — it takes no further work`);
    }
  }

  /**
   * A Closed ticket's status is frozen. The only way back is a reopen — the
   * client's request approved by the project manager / an Admin, or a staff
   * reopen of an internal ticket — which clears the stamps and moves the status
   * itself. Read off the live status on every call, so it holds again after each
   * reopen → resolve → close round.
   */
  private async assertNotClosed(
    ticket: { ticketStatus: string; customerCompanyId: string | null }, clientId: string, viewer: TicketViewer,
  ) {
    const current = await this.statusLabel(clientId, ticket.ticketStatus);
    // A Duplicate is closed too; only an Admin may take it back out (a mistaken mark).
    if (current === DUPLICATE_LABEL) {
      if (isAdmin(viewer)) return;
      throw new BadRequestException('This ticket is marked Duplicate and closed — only an Admin can change its status');
    }
    if (current !== 'closed') return;
    throw new BadRequestException(
      ticket.customerCompanyId
        ? 'This ticket is closed — its status can only change through a reopen request from the client, approved by the project manager or an Admin'
        : isAdmin(viewer)
          ? 'This ticket is closed — use Reopen to bring it back'
          : 'This ticket is closed — send a reopen request; an Admin approves it before the ticket reopens',
    );
  }

  async update(
    id: string,
    clientId: string,
    dto: UpdateTicketDto,
    actorId: string,
    viewer: TicketViewer,
  ) {
    const ticket = await this.findOne(id, clientId, viewer);
    this.assertNotHeld(ticket);
    // A tech lead the client ticked as a closer may make a finishing move — the
    // status alone, to Resolved / Rejected / Duplicate / Closed — and nothing else.
    const statusOnly = Object.entries(dto).every(([k, v]) => v === undefined || k === 'ticketStatus');
    const techLeadFinish = statusOnly && dto.ticketStatus !== undefined && dto.ticketStatus !== ticket.ticketStatus
      && FINISHING_STATUS_LABELS.includes(await this.statusLabel(clientId, dto.ticketStatus))
      && (await isTickedTechLead(this.prisma, clientId, ticket, viewer.id));
    if (!techLeadFinish) await this.assertNotTechTeam(ticket, clientId, viewer);
    // The status / priority panel belongs to the ticket's functional head, its
    // agent now and the Admins (client request); everyone else reads it.
    const panelChange = (dto.ticketStatus !== undefined && dto.ticketStatus !== ticket.ticketStatus)
      || (dto.priority !== undefined && dto.priority !== ticket.priority)
      || dto.estimatedHours !== undefined;
    if (panelChange && !techLeadFinish && !(await this.mayEditPanel(ticket, clientId, viewer))) {
      throw new ForbiddenException("Only the ticket's agent, its functional head or an Admin can change its status, priority or estimated hours");
    }
    // Estimated hours (client request): set once, never changed — not on a reopen
    // either — and the support-hours pool is charged for them the moment they are
    // saved. Once set, the priority is frozen too, Admins included.
    const settingEstimate = dto.estimatedHours !== undefined;
    if (settingEstimate) {
      if (ticket.estimatedHours != null) {
        throw new BadRequestException('Estimated hours are fixed once set — they cannot be changed');
      }
      if (!ticket.chargeByEstimate || !ticket.customerCompanyId) {
        throw new BadRequestException('This ticket does not take estimated hours');
      }
      await this.assertTicketOpen(ticket, clientId, 'setting its estimated hours');
      const est = Number(dto.estimatedHours);
      if (!(est > 0)) throw new BadRequestException('Estimated hours must be greater than zero');
      // Over the client's remaining hours: refused unless the pool allows excess
      // (tolerance hours counted) — the same rule logged time had.
      try {
        await this.customerProducts.assertHoursWithinAllowance(
          clientId, ticket.customerCompanyId, ticket.productId ?? null, est,
        );
      } catch {
        const pool = await this.customerProducts.productSupportHours(clientId, ticket.customerCompanyId, ticket.productId ?? '');
        const left = Number((pool.left ?? 0).toFixed(2));
        throw new BadRequestException(
          `${est} hrs is more than the client's remaining support hours (${left} hrs left) — their contract does not allow excess hours`,
        );
      }
    }
    if (dto.priority !== undefined && dto.priority !== ticket.priority && ticket.estimatedHours != null) {
      throw new BadRequestException('The priority is fixed once estimated hours are set');
    }
    const estimateNow = settingEstimate ? dto.estimatedHours : ticket.estimatedHours;

    // A status change can carry two lifecycle events: closing the ticket (stamps
    // closedDate) or resolving it (stamps resolvedAt and notifies the client).
    let closedDate = ticket.closedDate;
    let resolvedAt = ticket.resolvedAt;
    let resolvedById = ticket.resolvedById;
    let nowResolved = false;
    // When the status last moved. Stamped here so the detail screen can say how
    // long the ticket has stood where it is without walking the audit log.
    let statusChangedAt = ticket.statusChangedAt;
    // Display labels for the audit entry, so History reads "Open to In progress"
    // rather than quoting the tenant's raw picklist codes at the reader.
    let fromLabel = ticket.ticketStatus;
    let toLabel = dto.ticketStatus ?? ticket.ticketStatus;
    // The new status's meaning, for the status emails after the write.
    let movedTo: string | null = null;
    // The original a Duplicate points to (client request).
    let duplicateOf: { id: string; ticketNumber: string } | null = null;
    if (dto.ticketStatus && dto.ticketStatus !== ticket.ticketStatus) {
      const current = await this.statusLabel(clientId, ticket.ticketStatus);
      // Rejected, Duplicate and Awaiting from SAP are final (client request) — for
      // Admins too; the client raises a new ticket instead.
      if (FINAL_STATUS_LABELS.includes(current)) {
        throw new BadRequestException(
          `This ticket is ${await this.statusDisplay(clientId, ticket.ticketStatus)} — that is final. Raise a new ticket instead.`,
        );
      }
      // Resolved back to work is a reopen by the ticket's side (client request):
      // a reason, the client's reopen limit, the Reopened status and a fresh
      // resolution (date cleared, so re-resolving runs every check and notifies
      // the client again). The earlier resolution stays in the audit history.
      if (current === 'resolved'
        && !FINISHING_STATUS_LABELS.includes(await this.statusLabel(clientId, dto.ticketStatus))) {
        const reason = dto.reopenReason?.trim();
        if (!reason) throw new BadRequestException('Say why this ticket is being reopened');
        this.assertReopensLeft(await this.reopenWindow(clientId, ticket.resolvedAt, ticket.reopenedCount));
        await this.applyReopen(ticket, clientId, reason, actorId, actorId);
        closedDate = null;
        resolvedAt = null;
        resolvedById = null;
        statusChangedAt = new Date();
        dto = { ...dto, ticketStatus: undefined };
      }
    }
    if (dto.ticketStatus && dto.ticketStatus !== ticket.ticketStatus) {
      await this.assertNotClosed(ticket, clientId, viewer);
      const label = await this.statusLabel(clientId, dto.ticketStatus);
      movedTo = label;
      // Asking a client for more information says what is needed — it is
      // emailed to them and posted into the ticket's chat.
      if (label === AWAITING_CLIENT_STATUS && ticket.customerCompanyId && !dto.requestedInformation?.trim()) {
        throw new BadRequestException('Say what information you need from the client — it is emailed to them');
      }
      if (label === AWAITING_SAP_STATUS && !dto.sapNote?.trim()) {
        throw new BadRequestException('Say what is pending with SAP — the SAP reference and what it owes');
      }
      statusChangedAt = new Date();
      [fromLabel, toLabel] = await Promise.all([
        this.statusDisplay(clientId, ticket.ticketStatus),
        this.statusDisplay(clientId, dto.ticketStatus),
      ]);
      if (label === 'closed') this.assertStaffMayClose(ticket);
      // Resolved / Rejected / Duplicate / Closed: only whom the client screen names.
      if (FINISHING_STATUS_LABELS.includes(label)) await this.assertMayFinish(ticket, clientId, viewer);
      // Rejecting waits on outstanding work too (technical-assistance tasks
      // included), but needs no time or resolution notes — nothing was resolved.
      // Rejecting needs a reason, and — like Duplicate — only a ticket nobody has
      // started work on may be rejected (client request).
      // Once resolved — even once, since reopened — a ticket is never rejected or
      // marked Duplicate (client request): it was worked to an answer.
      if ((label === 'rejected' || label === DUPLICATE_LABEL) && (await this.everResolved(ticket))) {
        throw new BadRequestException(
          `This ticket has been resolved before — it cannot be marked ${label === 'rejected' ? 'Rejected' : 'Duplicate'}`,
        );
      }
      if (label === 'rejected') {
        if (!dto.rejectionReason?.trim()) throw new BadRequestException('Say why this ticket is being rejected');
        await this.assertNoTasks(id, 'Rejected');
      }
      // Duplicate closes the ticket under its own status (client request), and
      // only a ticket nobody has started work on may be marked so.
      if (label === DUPLICATE_LABEL) {
        await this.assertNoTasks(id, 'Duplicate');
        duplicateOf = await this.duplicateTarget(ticket, clientId, dto.duplicateOfId);
        if (!closedDate) closedDate = new Date();
      }
      if (label === 'resolved' || label === 'closed') {
        await this.assertTasksComplete(id, label);
        // TRs raised on the ticket itself (client request): all in PRD first — on the way in only.
        if (!ticket.resolvedAt) await assertTicketTransportsDone(this.prisma, id);
        await this.assertTimeLogged(ticket, label, estimateNow);
        // Only on the way in: a ticket resolved before this rule existed must
        // still be closable, and re-closing a resolved one is not a new sign-off.
        if (!ticket.resolvedAt) {
          this.assertResolutionNotes(ticket.resolution, label);
        }
      }
      if (label === 'closed' && !closedDate) closedDate = new Date();
      // Resolving from the status dropdown must stamp the same fields the
      // Resolution tab does, or the ticket still reads as "not resolved yet"
      // and the client has nothing to acknowledge.
      if (label === 'resolved' && !resolvedAt) {
        resolvedAt = new Date();
        resolvedById = actorId;
        nowResolved = true;
      }
    }

    const mergedCustomFields =
      dto.customFields !== undefined
        ? {
            ...((ticket.customFields as Record<string, unknown>) ?? {}),
            ...dto.customFields,
          }
        : undefined;

    // When priority changes, re-derive the SLA target + Due Date from the policy
    // (measured from ticket creation), unless a Due Date is explicitly supplied.
    let slaHours: number | undefined;
    let slaDue: Date | undefined;
    if (dto.priority && dto.priority !== ticket.priority) {
      const sla = await this.prisma.slaPolicy.findFirst({
        where: { clientId, priority: dto.priority, isActive: true },
      });
      if (sla) {
        slaHours = sla.resolutionHours;
        // Time already spent paused (waiting on the client) does not count.
        slaDue = new Date(
          new Date(ticket.createdAt).getTime() + sla.resolutionHours * 3600 * 1000 + ticket.slaPausedSeconds * 1000,
        );
      }
    }
    // The SLA clock pauses while the ticket waits on the client or on SAP and
    // resumes — due date pushed back by the wait — when it moves on.
    let slaPause: Prisma.TicketUpdateInput = {};
    if (movedTo && SLA_PAUSING_STATUSES.includes(movedTo) && !ticket.slaPausedAt && (slaDue ?? ticket.dueDate)) {
      slaPause = { slaPausedAt: new Date() };
    } else if (movedTo && !SLA_PAUSING_STATUSES.includes(movedTo) && ticket.slaPausedAt) {
      slaPause = this.slaResume({ ...ticket, dueDate: slaDue ?? ticket.dueDate });
    }

    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        ticketStatus: dto.ticketStatus,
        ...(movedTo === AWAITING_SAP_STATUS && { awaitingSapNote: dto.sapNote!.trim() }),
        priority: dto.priority,
        ticketCategory: dto.ticketCategory,
        subCategory: dto.subCategory,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : slaDue,
        expectedResolutionDate: dto.expectedResolutionDate
          ? new Date(dto.expectedResolutionDate)
          : slaDue,
        ...(slaHours !== undefined && { slaHours }),
        statusChangedAt,
        closedDate,
        resolvedAt,
        resolvedById,
        ...(movedTo === 'rejected' && { rejectionReason: dto.rejectionReason!.trim() }),
        ...(duplicateOf && { duplicateOfId: duplicateOf.id }),
        ...(settingEstimate && { estimatedHours: dto.estimatedHours, estimatedAt: new Date(), estimatedById: actorId }),
        ...slaPause,
        ...(mergedCustomFields !== undefined && {
          customFields: mergedCustomFields as Prisma.InputJsonValue,
        }),
        updatedBy: actorId,
      },
      include: {
        template: { select: { id: true, name: true, category: true } },
        technicians: {
          include: { user: { select: { id: true, username: true, name: true } } },
        },
      },
    });

    if (dto.ticketStatus && dto.ticketStatus !== ticket.ticketStatus) {
      await this.activity.log({
        ticketId: id,
        actorUserId: actorId,
        type: 'STATUS_CHANGED',
        summary: `Status changed from ${fromLabel} to ${toLabel}`
          + (movedTo === 'rejected' ? ` — ${dto.rejectionReason!.trim()}` : '')
          + (movedTo === AWAITING_SAP_STATUS ? ` — pending with SAP: ${dto.sapNote!.trim()}` : '')
          + (duplicateOf ? ` — duplicate of ${duplicateOf.ticketNumber}` : ''),
        meta: { from: ticket.ticketStatus, to: dto.ticketStatus },
      });
      if (closedDate && !ticket.closedDate) {
        await this.activity.log({ ticketId: id, actorUserId: actorId, type: 'CLOSED', summary: 'Ticket closed' });
        await this.notifyClosed(clientId, { ...ticket, ...updated }, actorId, 'STAFF');
      }
      if (movedTo === IN_PROGRESS_STATUS) {
        await this.notifyInProgress(clientId, ticket, actorId);
      }
      if (movedTo === AWAITING_CLIENT_STATUS && ticket.customerCompanyId) {
        await this.requestClientInformation(clientId, ticket, dto.requestedInformation!.trim(), actorId);
      }
    }
    if (settingEstimate) {
      const est = Number(dto.estimatedHours);
      // Charged now: a MONTHLY pool's ledger moves (FULL_AMC reads it on the fly),
      // and the "hours low" alert may trip.
      await this.customerProducts.adjustLoggedHours(
        clientId, ticket.customerCompanyId, ticket.productId ?? null, est, updated.estimatedAt ?? new Date(),
      );
      await this.customerProducts.alertOnLoggedHours(clientId, ticket.customerCompanyId, ticket.productId ?? null);
      await this.activity.log({
        ticketId: id,
        actorUserId: actorId,
        type: 'ESTIMATE_SET',
        summary: `Estimated hours set to ${est} — charged to the client's support hours; priority now fixed`,
        meta: { hours: est },
      });
    }
    if (dto.priority && dto.priority !== ticket.priority) {
      await this.activity.log({
        ticketId: id,
        actorUserId: actorId,
        type: 'PRIORITY_CHANGED',
        summary: `Priority changed to ${dto.priority}`,
        meta: { from: ticket.priority, to: dto.priority },
      });
    }
    // Only on the transition into Resolved — re-saving a resolved ticket must
    // not notify the client twice.
    if (nowResolved) {
      await this.activity.log({ ticketId: id, actorUserId: actorId, type: 'RESOLVED', summary: 'Ticket resolved' });
      await this.notifyResolved(updated, clientId, actorId);
    }
    return updated;
  }

  /**
   * 5. Additional Information Requested. A client ticket moved to "Awaiting
   * End-user Response" carries what is needed: it goes into the ticket's chat
   * (so the client sees it in the portal and can answer there), into History,
   * to the requester's bell, and to them by email. Never throws.
   */
  private async requestClientInformation(
    clientId: string,
    ticket: NotifyTicket,
    info: string,
    actorId: string,
  ) {
    try {
      const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } });
      await this.prisma.ticketMessage.create({
        data: {
          ticketId: ticket.id, channel: 'INTERNAL', direction: 'OUTBOUND', isInternal: true,
          authorUserId: actorId, authorName: actor ? displayName(actor) : null,
          body: `Additional information required:\n${info}`,
        },
      });
      await this.activity.log({
        ticketId: ticket.id, actorUserId: actorId, type: 'INFO_REQUESTED',
        summary: `Information requested from the client: ${info}`,
      });
      await this.fireEvent(clientId, 'INFO_REQUESTED', {
        ticket, actorId,
        vars: { info },
        bell: {
          client: {
            type: 'TICKET_INFO_REQUESTED', link: `/tickets/${ticket.id}?tab=conversation`,
            title: `Information needed · ${ticket.ticketNumber}`,
            body: info.length > 140 ? `${info.slice(0, 140)}…` : info,
          },
        },
        detail: 'waiting on the requester',
      });
    } catch (err) {
      this.logger.error(`Failed to request information on ${ticket.ticketNumber}`, err instanceof Error ? err.stack : String(err));
    }
  }

  /**
   * 6. Requestor Responded. Called by the chat, an emailed reply and the
   * comments thread whenever the client writes on their ticket. It acts only
   * while the ticket is "Awaiting End-user Response": the ticket goes back to
   * In Progress (so SLA escalation watches it again), and — when `email` — the
   * assigned agent gets the client's response. Returns whether it acted, so a
   * caller can skip its own email to the agent. Never throws.
   */
  async requesterResponded(
    ticketId: string,
    clientId: string,
    response: string,
    opts: { email: boolean; actorUserId?: string | null },
  ): Promise<boolean> {
    try {
      const t = await this.prisma.ticket.findFirst({
        where: { id: ticketId, clientId },
        select: {
          id: true, ticketNumber: true, subject: true, ticketStatus: true, customerCompanyId: true, productId: true,
          requestorUserId: true, requestorEmail: true, requestorName: true,
          dueDate: true, expectedResolutionDate: true, slaPausedAt: true, slaPausedSeconds: true, slaEscalatedFor: true,
        },
      });
      if (!t?.customerCompanyId) return false;
      if ((await this.statusLabel(clientId, t.ticketStatus)) !== AWAITING_CLIENT_STATUS) return false;
      const inProgress = await this.prisma.picklistOption.findFirst({
        where: { clientId, listKey: 'ticketStatus', isActive: true, label: { equals: 'In Progress', mode: 'insensitive' } },
        select: { value: true },
      });
      if (inProgress) {
        const from = await this.statusDisplay(clientId, t.ticketStatus);
        await this.prisma.ticket.update({
          where: { id: t.id },
          // Back to work: the SLA clock paused while waiting resumes.
          data: { ticketStatus: inProgress.value, statusChangedAt: new Date(), ...this.slaResume(t) },
        });
        await this.activity.log({
          ticketId: t.id, actorUserId: opts.actorUserId ?? null, type: 'STATUS_CHANGED',
          summary: `Status changed from ${from} to ${await this.statusDisplay(clientId, inProgress.value)} — the client responded`,
          meta: { from: t.ticketStatus, to: inProgress.value, auto: true },
        });
      }
      // When the client replied by email, that reply has already reached the agent.
      const excerpt = response.trim();
      await this.fireEvent(clientId, 'REQUESTER_RESPONDED', {
        ticket: t, actorId: opts.actorUserId, emailOff: !opts.email,
        vars: { response: excerpt },
        bell: {
          agent: {
            type: 'TICKET_REQUESTER_RESPONDED', title: `Client responded · ${t.ticketNumber}`,
            body: excerpt.length > 140 ? `${excerpt.slice(0, 140)}…` : excerpt,
          },
        },
      });
      return true;
    } catch (err) {
      this.logger.error(`Failed to handle a client response on ${ticketId}`, err instanceof Error ? err.stack : String(err));
      return false;
    }
  }

  /**
   * The writes that end an SLA pause (a ticket leaving "Awaiting End-user
   * Response"): the due date — and an expected resolution date that tracks it —
   * move later by the time spent waiting, which is added to the running total.
   * A ticket already escalated stays escalated: `slaEscalatedFor` follows the
   * shifted date, so the move alone never reads as a new breach. Empty when the
   * clock is not paused.
   */
  private slaResume(
    t: {
      slaPausedAt: Date | null; slaPausedSeconds: number; dueDate: Date | null;
      expectedResolutionDate: Date | null; slaEscalatedFor: Date | null;
    },
    now = new Date(),
  ): Prisma.TicketUpdateInput {
    if (!t.slaPausedAt) return {};
    const ms = Math.max(0, now.getTime() - t.slaPausedAt.getTime());
    const shift = (d: Date) => new Date(d.getTime() + ms);
    const due = t.dueDate;
    const same = (d: Date | null) => !!d && !!due && d.getTime() === due.getTime();
    return {
      slaPausedAt: null,
      slaPausedSeconds: t.slaPausedSeconds + Math.round(ms / 1000),
      ...(due && { dueDate: shift(due) }),
      ...(due && same(t.expectedResolutionDate) && { expectedResolutionDate: shift(due) }),
      ...(due && same(t.slaEscalatedFor) && { slaEscalatedFor: shift(due) }),
    };
  }

  /** 7. Ticket In Progress — staff moved the ticket to In Progress. Never throws. */
  private async notifyInProgress(clientId: string, ticket: NotifyTicket, actorId: string) {
    try {
      await this.fireEvent(clientId, 'TICKET_IN_PROGRESS', {
        ticket, actorId,
        vars: { latestUpdate: await this.latestStaffUpdate(ticket.id) },
        bell: {
          client: { type: 'TICKET_IN_PROGRESS', title: 'Ticket in progress', body: `${ticket.ticketNumber} — ${ticket.subject} is being worked on.` },
        },
      });
    } catch (err) {
      this.logger.error(`Failed to send the in-progress notice for ${ticket.ticketNumber}`, err instanceof Error ? err.stack : String(err));
    }
  }

  /** The newest chat message a member of staff wrote on the ticket — its "latest update". */
  private async latestStaffUpdate(ticketId: string): Promise<string | null> {
    const recent = await this.prisma.ticketMessage.findMany({
      // Never the internal chat — this goes into the client's email.
      where: { ticketId, authorUserId: { not: null }, channel: { not: 'STAFF' } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { authorUserId: true, body: true },
    });
    if (!recent.length) return null;
    const staff = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(recent.map((m) => m.authorUserId!))] }, customerCompanyId: null },
      select: { id: true },
    });
    const ids = new Set(staff.map((s) => s.id));
    return recent.find((m) => ids.has(m.authorUserId!))?.body.trim() || null;
  }

  /**
   * 11/12. SLA breach → escalation (hourly, `TicketSlaEscalationService`). An
   * open, live ticket past its `dueDate` is escalated once — a bell and an email
   * to the client product's project manager, else the tenant Admins.
   * `slaEscalatedFor` records the due date that was escalated, so a new due
   * date (a priority change) arms it again without any writer resetting it.
   * Skipped: tickets waiting on the client or on hold, a reopened ticket whose
   * due date had already passed when it was reopened (reopen keeps the old
   * one), and tickets whose SLA policy has "Escalation enabled" off. The
   * backlog that was already overdue when this shipped was marked as escalated
   * by `manual/ticket_sla_escalation.sql`.
   */
  async escalateBreachedSla(): Promise<{ escalated: number }> {
    const now = new Date();
    let escalated = 0;
    const clients = await this.prisma.client.findMany({ select: { id: true } });
    for (const { id: clientId } of clients) {
      const settled = await this.settledStatusValues(clientId);
      const overdue = await this.prisma.ticket.findMany({
        where: {
          clientId,
          dueDate: { lt: now },
          ticketStatus: { notIn: settled },
          approvalStatus: { in: ['NONE', 'APPROVED'] },
        },
        select: {
          id: true, ticketNumber: true, subject: true, ticketStatus: true, priority: true,
          dueDate: true, slaEscalatedFor: true, reopenedAt: true, customerCompanyId: true, productId: true,
          requestorUserId: true, requestorEmail: true, requestorName: true,
        },
      });
      for (const t of overdue) {
        const due = t.dueDate!;
        if (t.slaEscalatedFor && t.slaEscalatedFor.getTime() === due.getTime()) continue;
        if (t.reopenedAt && due <= t.reopenedAt) continue;
        const label = await this.statusLabel(clientId, t.ticketStatus);
        if (label === AWAITING_CLIENT_STATUS || label === ON_HOLD_STATUS || label === AWAITING_SAP_STATUS) continue;
        if (t.priority) {
          const policy = await this.prisma.slaPolicy.findFirst({
            where: { clientId, priority: t.priority, isActive: true },
            select: { escalationEnabled: true },
          });
          if (policy && !policy.escalationEnabled) continue;
        }
        // Marked first: a failing email must not repeat the escalation hourly.
        await this.prisma.ticket.update({ where: { id: t.id }, data: { slaEscalatedFor: due } });
        await this.escalate(clientId, t, now);
        escalated++;
      }
    }
    return { escalated };
  }

  /**
   * One escalation: 12. Ticket Escalated (to the client product's project
   * manager, by default), History naming who it reached, and 11. SLA Breached (to the agent, by default) at the same
   * moment — whoever the first reached is left out of the second. Who hears of
   * each is the Email Configuration. Never throws.
   */
  private async escalate(
    clientId: string,
    t: NotifyTicket & { dueDate: Date | null },
    now: Date,
  ) {
    try {
      const late = Math.max(0, now.getTime() - (t.dueDate?.getTime() ?? now.getTime()));
      const days = Math.floor(late / DAY_MS);
      const hours = Math.floor((late % DAY_MS) / 3_600_000);
      const delay = days ? `${days} day${days === 1 ? '' : 's'} ${hours} hour${hours === 1 ? '' : 's'}` : `${Math.max(hours, 1)} hour${hours > 1 ? 's' : ''}`;
      const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { dateFormat: true, timeFormat: true, timeZone: true } });
      const breachedOn = formatTenantStamp(t.dueDate, org);
      const remarks = await this.latestStaffUpdate(t.id);
      const label = `${t.ticketNumber} — ${t.subject}`;
      const reached = await this.fireEvent(clientId, 'TICKET_ESCALATED', {
        ticket: t,
        vars: { remarks, delay },
        extraFacts: { slaBreachDate: breachedOn, delayDuration: delay },
        bell: {
          staff: {
            type: 'TICKET_SLA_ESCALATED', title: `SLA breached · ${t.ticketNumber}`,
            body: `${label} is ${delay} past its SLA and has been escalated to you.`,
          },
        },
        detail: `${delay} past its SLA`,
      });
      // Named from whoever the Email Configuration actually reached — the
      // client product's project manager by default, nobody when it has none.
      const told = reached.size
        ? await this.prisma.user.findMany({ where: { id: { in: [...reached] } }, select: { username: true, name: true } })
        : [];
      const escalatedTo = told.map((u) => displayName(u)).filter(Boolean).join(', ') || null;
      await this.activity.log({
        ticketId: t.id, type: 'SLA_ESCALATED',
        summary: escalatedTo ? `SLA breached — escalated to ${escalatedTo}` : 'SLA breached — nobody to escalate to',
      });
      await this.fireEvent(clientId, 'SLA_BREACHED', {
        ticket: t,
        skipUserIds: [...reached],
        vars: { remarks, delay, escalatedTo },
        extraFacts: { slaBreachDate: breachedOn, delayDuration: delay },
        bell: {
          agent: {
            type: 'TICKET_SLA_BREACHED', title: `SLA breached · ${t.ticketNumber}`,
            body: `${label} is ${delay} past its SLA${escalatedTo ? ` and has been escalated to ${escalatedTo}` : ''}.`,
          },
        },
        detail: `${delay} past its SLA`,
      });
    } catch (err) {
      this.logger.error(`Failed to escalate ${t.ticketNumber}`, err instanceof Error ? err.stack : String(err));
    }
  }

  async assignTechnicians(
    id: string,
    clientId: string,
    userIds: string[],
    actorId: string,
    viewer: TicketViewer,
  ) {
    // A ticket may have at most one agent assigned.
    if (userIds.length > 1) {
      throw new BadRequestException('Only one agent can be assigned to a ticket');
    }
    const ticket = await this.findOne(id, clientId, viewer);
    // A manager hands a ticket round their own team (client request) whatever
    // else they are on it — the consultant lists do not limit that move.
    const withinTeam = new Set(isAdmin(viewer) ? [] : await this.teamReassignIds(ticket, clientId, viewer));
    const teamMove = userIds.length === 1 && withinTeam.has(userIds[0]);
    if (!teamMove) {
      if (await this.isTeamOnlyViewer(id, clientId, viewer)) {
        throw new ForbiddenException('You can only reassign this ticket to someone in your own team');
      }
      await this.assertNotTechTeam(ticket, clientId, viewer);
    }
    // Can't assign an agent to a ticket that hasn't cleared approval yet.
    if (ticket.approvalStatus !== 'NONE' && ticket.approvalStatus !== 'APPROVED') {
      throw new BadRequestException('This ticket is awaiting approval and cannot be assigned yet');
    }
    // A Closed ticket keeps the agent who worked it (client request): the agent
    // changes again only once it is reopened. Read off the live status label,
    // like the status freeze, so it holds again after every reopen → close round.
    const agentLabel = await this.statusLabel(clientId, ticket.ticketStatus);
    if (FINAL_STATUS_LABELS.includes(agentLabel)) {
      throw new BadRequestException('This ticket is finished — its assigned agent can no longer change');
    }
    if (agentLabel === 'closed') {
      throw new BadRequestException('This ticket is closed — its assigned agent can only change once the ticket is reopened');
    }

    const ownedUsers = await this.prisma.user.count({
      where: { id: { in: userIds }, clientId },
    });
    if (ownedUsers !== userIds.length) {
      throw new BadRequestException(
        'One or more users do not belong to your organization',
      );
    }
    // With technical assistance categories on, the ticket's owner hands it on
    // only by changing its module (`changeModule`); an Admin and the client's
    // project manager are exempt (client decision).
    const enforced = await techAssistanceEnabled(this.prisma, clientId);
    // The functional head hands it to their own consultants directly (client
    // request): the client's Functional consultants on this module and its
    // default Functional consultants — themselves included. Never to nobody.
    const headList = !teamMove ? await this.headReassignList(ticket, clientId, viewer) : null;
    if (headList) {
      if (userIds.length !== 1) throw new BadRequestException('Pick the consultant to hand this ticket to');
      if (!headList.includes(userIds[0])) {
        throw new ForbiddenException("You can hand this ticket only to this module's functional consultants or the client's default functional consultants");
      }
    }
    if (!teamMove && !headList && enforced && !isAdmin(viewer) && !(await this.isProjectManager(clientId, viewer.id, ticket))) {
      throw new ForbiddenException(
        "Change the ticket's module to hand it to that module's functional consultant — only an Admin or the project manager can reassign it directly",
      );
    }
    // Only someone on the Assigned agent field's list may take it (client
    // request) — for a client's ticket that is the client's consultants for the
    // product, its default consultants and the product's project manager — so
    // the screen and the rule cannot disagree. Clearing the agent is always allowed.
    if (userIds.length && !teamMove && !headList) {
      const allowed = new Set((await this.assignableFor(ticket, clientId)).map((u) => u.id));
      const outside = userIds.filter((uid) => !allowed.has(uid));
      if (outside.length) {
        const who = await this.prisma.user.findMany({ where: { id: { in: outside } }, select: { username: true, name: true } });
        if (enforced) {
          throw new BadRequestException(ticket.customerCompanyId
            ? `${who.map(displayName).join(', ') || 'That agent'} is not one of this client's Functional or Others consultants for this ticket's product and module, or its default consultants — add them on the client screen first.`
            : `${who.map(displayName).join(', ') || 'That agent'} is not a functional consultant for this ticket's product and module.`);
        }
        throw new BadRequestException(
          ticket.customerCompanyId
            ? `${who.map(displayName).join(', ') || 'That agent'} is not one of this client's consultants for the product, a default consultant or its project manager — add them on the client's screen first.`
            : `${who.map(displayName).join(', ') || 'That agent'} is not set up for this ticket's product/module — add them on the product screen first.`,
        );
      }
    }

    // Who held it before — read *before* the deleteMany below wipes the rows, or
    // the outgoing agent is unrecoverable and cannot be told they've handed it on.
    const previous = (
      await this.prisma.ticketTechnician.findMany({
        where: { ticketId: id },
        include: { user: { select: { id: true, username: true, name: true, email: true, phone: true } } },
      })
    ).map((t) => t.user);

    await this.prisma.ticketTechnician.deleteMany({ where: { ticketId: id } });
    if (userIds.length) {
      await this.prisma.ticketTechnician.createMany({
        data: userIds.map((userId) => ({ ticketId: id, userId })),
      });
    }
    await this.prisma.ticket.update({
      where: { id },
      data: { updatedBy: actorId },
    });

    const incoming = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, username: true, name: true, email: true, phone: true },
        })
      : [];
    const assignees = incoming.length ? incoming.map(displayName).join(', ') : 'nobody';
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'ASSIGNED',
      summary: `Assigned to ${assignees}`,
      meta: { userIds },
    });

    // Only on a real change: re-PUTting the same agent is idempotent and must not
    // send a second round of mail to the client.
    const changed =
      previous.length !== incoming.length ||
      previous.some((p) => !incoming.some((n) => n.id === p.id));
    if (changed) {
      await this.announceAssignment(clientId, ticket, actorId, previous, incoming);
    }

    return this.findOne(id, clientId);
  }

  // ---- Module hand-over (technical assistance categories on) ----------------

  private async isProjectManager(
    clientId: string, userId: string, t: { customerCompanyId: string | null; productId: string | null },
  ): Promise<boolean> {
    if (!t.customerCompanyId || !t.productId) return false;
    const managed = await this.managedProducts(clientId, userId);
    return managed.some((m) => m.customerCompanyId === t.customerCompanyId && m.productId === t.productId);
  }

  /**
   * What the Details tab needs to enforce the functional ownership rules: whether
   * the viewer may pick the agent directly, may change the module, and which
   * modules there are (with each one's head, who would take the ticket).
   */
  async ownership(id: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    const enabled = await techAssistanceEnabled(this.prisma, clientId);
    if (!enabled) return { enabled, canReassign: true, headReassign: false, canChangeModule: false, modules: [], headId: null };
    // The current module's functional head — the Details tab's hover hint.
    const headId = await functionalHead(this.prisma, clientId, ticket);
    const fullReassign = isAdmin(viewer) || (await this.isProjectManager(clientId, viewer.id, ticket));
    // The head reassigns too, to their own consultants (`headReassign`: no "Unassigned").
    const headReassign = !fullReassign && headId === viewer.id;
    const canReassign = fullReassign || headReassign;
    const isOwner = ticket.technicians.some((t) => t.user.id === viewer.id);
    const [modules, cp] = ticket.productId
      ? await Promise.all([
          this.prisma.productModule.findMany({
            where: { productId: ticket.productId, product: { clientId } },
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            select: { id: true, name: true },
          }),
          ticket.customerCompanyId
            ? this.prisma.customerCompanyProduct.findFirst({
                where: { customerCompanyId: ticket.customerCompanyId, productId: ticket.productId },
                select: { inactiveModuleIds: true },
              })
            : null,
        ])
      : [[], null];
    const off = new Set(cp?.inactiveModuleIds ?? []);
    const choices = modules.filter((m) => m.id !== ticket.moduleId && !off.has(m.id));
    // The functional head (and the agent) ask; the project manager, the account
    // manager and Admins change it directly — see `moduleChangeRights`.
    const canChangeModule = (fullReassign || isOwner || headId === viewer.id) && choices.length > 0;
    const withHeads = [];
    if (canChangeModule) {
      for (const m of choices) {
        const headId = await functionalHead(this.prisma, clientId, { ...ticket, moduleId: m.id });
        const head = headId
          ? await this.prisma.user.findUnique({ where: { id: headId }, select: { username: true, name: true } })
          : null;
        withHeads.push({ id: m.id, name: m.name, headName: head ? displayName(head) : null });
      }
    }
    return { enabled, canReassign, headReassign, canChangeModule, modules: withHeads, headId };
  }

  /**
   * Who may move this ticket to another module, and how (client request,
   * 2026-12-29). An Admin, the client product's project manager and the client's
   * account manager change it directly. The ticket's agent and its functional
   * head ask, as does the client (its company admin, or the employee who raised
   * it) until a task on it has been assigned; the account manager or project
   * manager decides (`moduleChangeDeciders`).
   */
  private async moduleChangeRights(
    ticket: { id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null; technicians: { user: { id: string } }[] },
    clientId: string,
    viewer: TicketViewer,
  ): Promise<{ direct: boolean; mayRequest: boolean; blocked: string | null }> {
    if (isCustomerSide(viewer)) {
      const assigned = await this.prisma.ticketTask.count({ where: { ticketId: ticket.id, assigneeUserId: { not: null } } });
      return {
        direct: false,
        mayRequest: true,
        blocked: assigned ? 'A task on this ticket has been assigned, so its module can no longer be changed' : null,
      };
    }
    const direct = isAdmin(viewer)
      || (await this.isProjectManager(clientId, viewer.id, ticket))
      || (!!ticket.customerCompanyId && (await this.managedClients(clientId, viewer.id)).includes(ticket.customerCompanyId));
    if (direct) return { direct: true, mayRequest: false, blocked: null };
    const holds = ticket.technicians.some((t) => t.user.id === viewer.id);
    const heads = !holds && (await functionalHead(this.prisma, clientId, ticket)) === viewer.id;
    return { direct: false, mayRequest: holds || heads, blocked: null };
  }

  /**
   * Who decides a module change request: the client's account manager and the
   * client product's project manager (either one), else — neither set, or an
   * internal ticket — the tenant Admins. An Admin may always decide.
   */
  private async moduleChangeDeciders(
    clientId: string, ticket: { customerCompanyId: string | null; productId: string | null },
  ): Promise<{ ids: string[]; label: string; named: boolean }> {
    const people: { id: string; name: string; role: string }[] = [];
    if (ticket.customerCompanyId) {
      const [company, cp] = await Promise.all([
        this.prisma.customerCompany.findFirst({
          where: { id: ticket.customerCompanyId, clientId },
          select: { accountManager: { select: { id: true, username: true, name: true, isActive: true } } },
        }),
        ticket.productId
          ? this.prisma.customerCompanyProduct.findFirst({
              where: { customerCompanyId: ticket.customerCompanyId, productId: ticket.productId },
              select: { productManager: { select: { id: true, username: true, name: true, isActive: true } } },
            })
          : null,
      ]);
      const am = company?.accountManager;
      const pm = cp?.productManager;
      if (am?.isActive) people.push({ id: am.id, name: displayName(am), role: 'account manager' });
      if (pm?.isActive) {
        const same = people.find((p) => p.id === pm.id);
        if (same) same.role = 'account manager and project manager';
        else people.push({ id: pm.id, name: displayName(pm), role: 'project manager' });
      }
    }
    if (people.length) {
      return { ids: people.map((p) => p.id), label: people.map((p) => `${p.name} (${p.role})`).join(' or '), named: true };
    }
    return { ids: (await this.tenantAdmins(clientId)).map((a) => a.id), label: 'an Admin', named: false };
  }

  /** The module a change targets, checked: same product, switched on for the client, with a functional head. */
  private async moduleChangeTarget(
    ticket: { customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    clientId: string,
    moduleId: string,
  ) {
    if (moduleId === ticket.moduleId) throw new BadRequestException('The ticket is already on that module');
    const mod = ticket.productId
      ? await this.prisma.productModule.findFirst({
          where: { id: moduleId, productId: ticket.productId, product: { clientId } },
          select: { id: true, name: true },
        })
      : null;
    if (!mod) throw new BadRequestException("That module does not belong to this ticket's product");
    if (ticket.customerCompanyId && ticket.productId) {
      const cp = await this.prisma.customerCompanyProduct.findFirst({
        where: { customerCompanyId: ticket.customerCompanyId, productId: ticket.productId },
        select: { inactiveModuleIds: true },
      });
      if (cp?.inactiveModuleIds.includes(mod.id)) throw new BadRequestException(`${mod.name} is switched off for this client`);
    }
    const headId = await functionalHead(this.prisma, clientId, { ...ticket, moduleId: mod.id });
    if (!headId) {
      throw new BadRequestException(`No primary functional consultant is set for ${mod.name} on this client's product`);
    }
    return { mod, headId };
  }

  /** What the ticket screen's Module field needs: who may change it, how, and any request waiting. */
  async moduleChangeState(id: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    const enabled = await techAssistanceEnabled(this.prisma, clientId);
    const latest = await this.prisma.ticketModuleChangeRequest.findFirst({
      where: { ticketId: id }, orderBy: { requestedAt: 'desc' },
    });
    const pending = latest?.status === 'PENDING' ? latest : null;
    const deciders = pending || enabled ? await this.moduleChangeDeciders(clientId, ticket) : null;
    const rights = enabled ? await this.moduleChangeRights(ticket, clientId, viewer) : { direct: false, mayRequest: false, blocked: null };
    const canDecide = !!pending && !isCustomerSide(viewer) && (isAdmin(viewer) || deciders!.ids.includes(viewer.id));
    const open = ['NONE', 'APPROVED'].includes(ticket.approvalStatus)
      && !['resolved', 'closed', ...FINAL_STATUS_LABELS].includes(await this.statusLabel(clientId, ticket.ticketStatus));
    const canChange = enabled && open && !pending && !rights.blocked && (rights.direct || rights.mayRequest);
    const modules: { id: string; name: string; headName: string | null }[] = [];
    if (canChange && ticket.productId) {
      const [all, cp] = await Promise.all([
        this.prisma.productModule.findMany({
          where: { productId: ticket.productId, product: { clientId } },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: { id: true, name: true },
        }),
        ticket.customerCompanyId
          ? this.prisma.customerCompanyProduct.findFirst({
              where: { customerCompanyId: ticket.customerCompanyId, productId: ticket.productId },
              select: { inactiveModuleIds: true },
            })
          : null,
      ]);
      const off = new Set(cp?.inactiveModuleIds ?? []);
      for (const m of all.filter((x) => x.id !== ticket.moduleId && !off.has(x.id))) {
        const headId = await functionalHead(this.prisma, clientId, { ...ticket, moduleId: m.id });
        const head = headId ? await this.prisma.user.findUnique({ where: { id: headId }, select: { username: true, name: true } }) : null;
        // A client is never shown the provider's consultants: a module with no head simply isn't offered.
        if (isCustomerSide(viewer)) { if (head) modules.push({ id: m.id, name: m.name, headName: null }); }
        else modules.push({ id: m.id, name: m.name, headName: head ? displayName(head) : null });
      }
    }
    const rejected = latest?.status === 'REJECTED' ? latest : null;
    return {
      enabled,
      direct: rights.direct,
      canChange: canChange && modules.length > 0,
      blockedReason: enabled && open && !pending ? rights.blocked : null,
      modules,
      deciderLabel: deciders?.label ?? null,
      canDecide,
      pending: pending && {
        id: pending.id,
        fromModuleName: pending.fromModuleName,
        toModuleName: pending.toModuleName,
        reason: pending.reason,
        requestedByName: pending.requestedByName,
        requestedAt: pending.requestedAt,
        mine: pending.requestedById === viewer.id,
      },
      lastRejected: rejected && {
        toModuleName: rejected.toModuleName,
        decidedByName: rejected.decidedByName,
        decidedAt: rejected.decidedAt,
        decisionNote: rejected.decisionNote,
        mine: rejected.requestedById === viewer.id,
      },
    };
  }

  /**
   * Change module, or ask to: an Admin, the project manager and the account
   * manager move it at once; the ticket's agent, its functional head and the
   * client send a request for approval (`moduleChangeRights`).
   */
  async changeModule(id: string, clientId: string, dto: { moduleId: string; reason?: string }, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    if (!(await techAssistanceEnabled(this.prisma, clientId))) {
      throw new BadRequestException('Changing the module needs technical assistance categories switched on');
    }
    this.assertNotHeld(ticket);
    await this.assertTicketOpen(ticket, clientId, 'changing its module');
    const rights = await this.moduleChangeRights(ticket, clientId, viewer);
    if (!rights.direct && !rights.mayRequest) {
      throw new ForbiddenException("Only the ticket's agent, its functional head, the client, the account manager, the project manager or an Admin can change its module");
    }
    if (rights.blocked) throw new BadRequestException(rights.blocked);
    const pending = await this.prisma.ticketModuleChangeRequest.findFirst({ where: { ticketId: id, status: 'PENDING' } });
    const { mod, headId } = await this.moduleChangeTarget(ticket, clientId, dto.moduleId);
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } });
    const actorName = actor ? displayName(actor) : null;

    if (rights.direct) {
      // A direct change settles any request still waiting.
      if (pending) {
        await this.prisma.ticketModuleChangeRequest.update({
          where: { id: pending.id },
          data: { status: 'CANCELLED', decidedById: actorId, decidedByName: actorName, decidedAt: new Date() },
        });
      }
      await this.applyModuleChange(ticket, clientId, mod, headId, actorId);
      if (pending && pending.requestedById !== actorId) {
        await this.notifications
          .notifyMany([pending.requestedById], {
            clientId, type: 'TICKET_MODULE_CHANGE_DECIDED', ticketId: id,
            title: `Module change request closed · ${ticket.ticketNumber}`,
            body: `${actorName ?? 'Someone'} moved ${ticket.subject} to ${mod.name} directly, so your request is no longer needed.`,
          })
          .catch((err) => this.logger.error('Failed to notify a superseded module change request', err instanceof Error ? err.stack : String(err)));
      }
      // No viewer: handing the ticket over can end the actor's own access to it.
      return { changed: true, requested: false, ticket: await this.findOne(id, clientId) };
    }

    if (pending) throw new BadRequestException('A module change for this ticket is already waiting for approval');
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('Say why the module should change — whoever approves it reads this');
    const from = ticket.moduleId
      ? await this.prisma.productModule.findUnique({ where: { id: ticket.moduleId }, select: { name: true } })
      : null;
    await this.prisma.ticketModuleChangeRequest.create({
      data: {
        clientId, ticketId: id,
        fromModuleId: ticket.moduleId, fromModuleName: from?.name ?? null,
        toModuleId: mod.id, toModuleName: mod.name,
        reason, requestedById: actorId, requestedByName: actorName,
      },
    });
    const deciders = await this.moduleChangeDeciders(clientId, ticket);
    await this.activity.log({
      ticketId: id, actorUserId: actorId, type: 'MODULE_CHANGE_REQUESTED',
      summary: `Module change from ${from?.name ?? 'none'} to ${mod.name} requested, for ${deciders.label} approval: ${reason}`,
      meta: { fromModuleId: ticket.moduleId, toModuleId: mod.id, reason },
    });
    await this.notifications
      .notifyMany(deciders.ids.filter((d) => d !== actorId), {
        clientId, type: 'TICKET_MODULE_CHANGE_REQUESTED', ticketId: id,
        title: `Module change approval needed · ${ticket.ticketNumber}`,
        body: `${actorName ?? 'Someone'} asked to move ${ticket.subject} from ${from?.name ?? 'no module'} to ${mod.name}. Reason: ${reason}`,
      })
      .catch((err) => this.logger.error('Failed to notify a module change request', err instanceof Error ? err.stack : String(err)));
    return { changed: false, requested: true, deciderLabel: deciders.label };
  }

  /** The pending module change request, and the viewer's right to decide it. */
  private async pendingModuleChange(ticket: { id: string; customerCompanyId: string | null; productId: string | null }, clientId: string, viewer: TicketViewer) {
    const pending = await this.prisma.ticketModuleChangeRequest.findFirst({ where: { ticketId: ticket.id, status: 'PENDING' } });
    if (!pending) throw new BadRequestException('There is no module change request waiting on this ticket');
    const deciders = await this.moduleChangeDeciders(clientId, ticket);
    const mayDecide = !isCustomerSide(viewer) && (isAdmin(viewer) || deciders.ids.includes(viewer.id));
    return { pending, mayDecide };
  }

  async approveModuleChange(id: string, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    const { pending, mayDecide } = await this.pendingModuleChange(ticket, clientId, viewer);
    if (!mayDecide) throw new ForbiddenException("Only the client's account manager, the project manager or an Admin can decide this request");
    this.assertNotHeld(ticket);
    await this.assertTicketOpen(ticket, clientId, 'changing its module — reject the request instead');
    // The client asks only until a task is assigned; one assigned since closes that door.
    const requester = await this.prisma.user.findUnique({ where: { id: pending.requestedById }, select: { customerCompanyId: true } });
    if (requester?.customerCompanyId) {
      const assigned = await this.prisma.ticketTask.count({ where: { ticketId: id, assigneeUserId: { not: null } } });
      if (assigned) throw new BadRequestException('A task on this ticket has been assigned since the client asked, so its module can no longer change — reject the request instead');
    }
    if (pending.fromModuleId !== ticket.moduleId) {
      throw new BadRequestException('The ticket has moved module since this was asked — reject the request instead');
    }
    const { mod, headId } = await this.moduleChangeTarget(ticket, clientId, pending.toModuleId);
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } });
    const actorName = actor ? displayName(actor) : null;
    await this.prisma.ticketModuleChangeRequest.update({
      where: { id: pending.id },
      data: { status: 'APPROVED', decidedById: actorId, decidedByName: actorName, decidedAt: new Date() },
    });
    await this.activity.log({
      ticketId: id, actorUserId: actorId, type: 'MODULE_CHANGE_APPROVED',
      summary: `Module change to ${mod.name} approved`, meta: { requestId: pending.id },
    });
    await this.applyModuleChange(ticket, clientId, mod, headId, actorId);
    if (pending.requestedById !== actorId) {
      await this.notifications
        .notifyMany([pending.requestedById], {
          clientId, type: 'TICKET_MODULE_CHANGE_DECIDED', ticketId: id,
          title: `Module change approved · ${ticket.ticketNumber}`,
          body: `${actorName ?? 'The approver'} approved moving ${ticket.subject} to ${mod.name}.`,
        })
        .catch((err) => this.logger.error('Failed to notify a module change decision', err instanceof Error ? err.stack : String(err)));
    }
    return this.findOne(id, clientId);
  }

  async rejectModuleChange(id: string, clientId: string, dto: { reason?: string }, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    const { pending, mayDecide } = await this.pendingModuleChange(ticket, clientId, viewer);
    if (!mayDecide) throw new ForbiddenException("Only the client's account manager, the project manager or an Admin can decide this request");
    const note = dto?.reason?.trim();
    if (!note) throw new BadRequestException('Say why the module change is rejected — whoever asked sees this');
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } });
    const actorName = actor ? displayName(actor) : null;
    await this.prisma.ticketModuleChangeRequest.update({
      where: { id: pending.id },
      data: { status: 'REJECTED', decidedById: actorId, decidedByName: actorName, decidedAt: new Date(), decisionNote: note },
    });
    await this.activity.log({
      ticketId: id, actorUserId: actorId, type: 'MODULE_CHANGE_REJECTED',
      summary: `Module change to ${pending.toModuleName} rejected: ${note}`, meta: { requestId: pending.id, reason: note },
    });
    if (pending.requestedById !== actorId) {
      await this.notifications
        .notifyMany([pending.requestedById], {
          clientId, type: 'TICKET_MODULE_CHANGE_DECIDED', ticketId: id,
          title: `Module change rejected · ${ticket.ticketNumber}`,
          body: `${actorName ?? 'The approver'} rejected moving ${ticket.subject} to ${pending.toModuleName}. Reason: ${note}`,
        })
        .catch((err) => this.logger.error('Failed to notify a module change decision', err instanceof Error ? err.stack : String(err)));
    }
    return { ok: true };
  }

  /** Whoever asked takes back a module change request nobody has decided yet. */
  async withdrawModuleChange(id: string, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    const { pending } = await this.pendingModuleChange(ticket, clientId, viewer);
    if (pending.requestedById !== actorId) throw new ForbiddenException('Only whoever asked can withdraw this request');
    await this.prisma.ticketModuleChangeRequest.update({
      where: { id: pending.id },
      data: { status: 'WITHDRAWN', decidedById: actorId, decidedByName: pending.requestedByName, decidedAt: new Date() },
    });
    await this.activity.log({
      ticketId: id, actorUserId: actorId, type: 'MODULE_CHANGE_WITHDRAWN',
      summary: `Module change request to ${pending.toModuleName} withdrawn`, meta: { requestId: pending.id },
    });
    return { ok: true };
  }

  /** Move the ticket to the module and hand it to that module's functional head. */
  private async applyModuleChange(
    ticket: Awaited<ReturnType<TicketsService['findOne']>>,
    clientId: string,
    mod: { id: string; name: string },
    headId: string,
    actorId: string,
  ) {
    const id = ticket.id;
    const userSelect = { id: true, username: true, name: true, email: true, phone: true } as const;
    const previous = (
      await this.prisma.ticketTechnician.findMany({ where: { ticketId: id }, include: { user: { select: userSelect } } })
    ).map((t) => t.user);
    const from = ticket.moduleId
      ? await this.prisma.productModule.findUnique({ where: { id: ticket.moduleId }, select: { name: true } })
      : null;
    await this.prisma.ticket.update({ where: { id }, data: { moduleId: mod.id, updatedBy: actorId } });
    await this.activity.log({
      ticketId: id, actorUserId: actorId, type: 'MODULE_CHANGED',
      summary: `Module changed from ${from?.name ?? 'none'} to ${mod.name}`,
    });
    if (previous.length !== 1 || previous[0].id !== headId) {
      await this.prisma.ticketTechnician.deleteMany({ where: { ticketId: id } });
      await this.prisma.ticketTechnician.create({ data: { ticketId: id, userId: headId } });
      const incoming = await this.prisma.user.findMany({ where: { id: headId }, select: userSelect });
      await this.activity.log({
        ticketId: id, actorUserId: actorId, type: 'ASSIGNED',
        summary: `Assigned to ${incoming.map(displayName).join(', ')}`, meta: { userIds: [headId] },
      });
      await this.announceAssignment(clientId, { ...ticket, moduleId: mod.id } as NotifyTicket, actorId, previous, incoming);
    }
  }

  // ---- Activity (History) --------------------------------------------------

  async getActivity(id: string, clientId: string, viewer: TicketViewer) {
    await this.findOne(id, clientId, viewer);
    // The internal chat's entries and the Log time card's (a staff record) are the provider's alone.
    const activities = (await this.activity.list(id)).filter((a) => !(isCustomerSide(viewer) && (a.type === 'STAFF_CHAT' || a.type === 'TIME_LOGGED')));
    // History names people by their full name, not their username — a username
    // is often an employee id (client request). Assignment lines are rebuilt
    // from the ids in `meta`, so entries written before this read the same.
    const metaIds = (a: { type: string; meta: Prisma.JsonValue }): string[] => {
      if (a.type !== 'ASSIGNED' || !a.meta || typeof a.meta !== 'object' || Array.isArray(a.meta)) return [];
      const m = a.meta as { userId?: unknown; userIds?: unknown };
      if (Array.isArray(m.userIds)) return m.userIds.filter((x): x is string => typeof x === 'string');
      return typeof m.userId === 'string' ? [m.userId] : [];
    };
    const ids = Array.from(new Set([
      ...activities.map((a) => a.actorUserId).filter((x): x is string => !!x),
      ...activities.flatMap(metaIds),
    ]));
    const users = ids.length
      ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true, name: true } })
      : [];
    const nameById = new Map(users.map((u) => [u.id, displayName(u)]));
    const summaryOf = (a: (typeof activities)[number]) => {
      if (a.type !== 'ASSIGNED') return a.summary;
      const people = metaIds(a);
      const names = people.map((uid) => nameById.get(uid));
      if (names.some((n) => !n)) return a.summary; // someone since deleted: keep what was written
      const auto = (a.meta as { auto?: unknown } | null)?.auto === true;
      return auto ? `Auto-assigned to ${names[0]}` : `Assigned to ${names.length ? names.join(', ') : 'nobody'}`;
    };
    return activities.map((a) => ({
      ...a,
      summary: summaryOf(a),
      // The live name wins over a stored one, so a renamed user reads right.
      actorName: (a.actorUserId ? nameById.get(a.actorUserId) : undefined) ?? a.actorName ?? null,
    }));
  }

  /**
   * Who the Assigned agent field offers for this ticket (client request), in
   * priority order — never re-sorted A–Z:
   *   1. the client's own consultants for this product (this module's rows
   *      first, then the whole-product rows), primary first;
   *   2. the client's default consultants (contract-level rows), primary first;
   *   3. the client product's project manager.
   * The agents on the Products screen are deliberately **not** offered for a
   * client's ticket. An internal ticket (no client) has none of those, so it
   * still offers the product/module's own agents; a ticket with no product
   * offers all staff. Whoever holds the ticket now is always listed (last, if
   * not already in a tier), so the field never shows blank. Active internal
   * staff only. `assignTechnicians` refuses anyone outside this list.
   */
  async assignableAgents(id: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    if (isAdmin(viewer)) return this.assignableFor(ticket, clientId);
    // The functional head picks from their own consultants only (client request).
    const headList = await this.headReassignList(ticket, clientId, viewer);
    if (headList) {
      const users = await this.prisma.user.findMany({
        where: { clientId, customerCompanyId: null, OR: [{ id: { in: headList }, isActive: true }, { id: { in: ticket.technicians.map((t) => t.user.id) } }] },
        select: { id: true, username: true, name: true },
      });
      const rank = new Map(headList.map((uid, i) => [uid, i]));
      return users.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || displayName(a).localeCompare(displayName(b)));
    }
    const team = await this.teamReassignIds(ticket, clientId, viewer);
    const teamOnly = await this.isTeamOnlyViewer(id, clientId, viewer);
    if (!team.length && !teamOnly) return this.assignableFor(ticket, clientId);
    // A manager is offered their team; if they also work this ticket directly,
    // the ordinary list stays ahead of it.
    const base = teamOnly ? [] : await this.assignableFor(ticket, clientId);
    const extra = await this.prisma.user.findMany({
      where: { id: { in: [...team, ...ticket.technicians.map((t) => t.user.id)] }, clientId },
      select: { id: true, username: true, name: true },
    });
    const listed = new Set(base.map((u) => u.id));
    return [
      ...base,
      ...extra.filter((u) => !listed.has(u.id)).sort((a, b) => displayName(a).localeCompare(displayName(b))),
    ];
  }

  /**
   * With technical assistance on, the ticket's functional head (not an Admin or
   * the project manager, who keep the full list) reassigns directly, to their own
   * consultants (`headReassignTeam`). Null when that rule doesn't apply.
   */
  private async headReassignList(
    t: { productId: string | null; moduleId: string | null; customerCompanyId: string | null },
    clientId: string,
    viewer: TicketViewer,
  ): Promise<string[] | null> {
    if (isCustomerSide(viewer) || isAdmin(viewer) || !t.productId) return null;
    if (!(await techAssistanceEnabled(this.prisma, clientId))) return null;
    if ((await functionalHead(this.prisma, clientId, t)) !== viewer.id) return null;
    if (await this.isProjectManager(clientId, viewer.id, t)) return null;
    const team = await headReassignTeam(this.prisma, clientId, t);
    return team.includes(viewer.id) ? team : [viewer.id, ...team];
  }

  /** `assignableAgents` for a ticket already loaded — also the gate in `assignTechnicians`. */
  private async assignableFor(
    t: { productId: string | null; moduleId: string | null; customerCompanyId: string | null; technicians: { user: { id: string } }[] },
    clientId: string,
  ) {
    const select = { id: true, username: true, name: true } as const;
    const holders = t.technicians.map((x) => x.user.id);
    const byName = (a: { username: string; name: string | null }, b: { username: string; name: string | null }) =>
      displayName(a).localeCompare(displayName(b), undefined, { sensitivity: 'base', numeric: true });
    if (!t.productId) {
      const users = await this.prisma.user.findMany({ where: { clientId, isActive: true, customerCompanyId: null }, select });
      return users.sort(byName);
    }

    // Candidate ids in priority order; the first appearance of a person wins.
    let ordered: string[];
    if (await techAssistanceEnabled(this.prisma, clientId)) {
      // Functional and Others consultants (and the project manager) — never technical.
      // A client's ticket offers the client's own people alone — its consultants
      // for this module / product and its default consultants — never the
      // Products screen's list (client request, 2026-12-29: an Admin too). An
      // internal ticket has no client lists, so it keeps the Products screen's.
      const cp = t.customerCompanyId
        ? await this.prisma.customerCompanyProduct.findFirst({
            where: { customerCompanyId: t.customerCompanyId, productId: t.productId },
            select: { productManagerId: true },
          })
        : null;
      // The client's **Others** consultants come too (client request, 2026-12-29):
      // this module's / product's, then its defaults — after the Functional ones.
      const others = t.customerCompanyId
        ? await this.prisma.customerConsultant.findMany({
            where: {
              clientId, customerCompanyId: t.customerCompanyId, track: null,
              OR: [
                { productId: t.productId, moduleId: null },
                ...(t.moduleId ? [{ productId: t.productId, moduleId: t.moduleId }] : []),
                { productId: null, moduleId: null },
              ],
            },
            select: { userId: true, productId: true, isPrimary: true },
            orderBy: { createdAt: 'asc' },
          })
        : [];
      const otherIds = [
        ...others.filter((o) => o.productId).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)),
        ...others.filter((o) => !o.productId).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)),
      ].map((o) => o.userId);
      ordered = [
        ...(await functionalTeam(this.prisma, clientId, t, t.customerCompanyId ? { catalogue: false } : {})),
        ...otherIds,
        ...(cp?.productManagerId ? [cp.productManagerId] : []),
      ];
    } else if (t.customerCompanyId) {
      const [rows, cp] = await Promise.all([
        this.prisma.customerConsultant.findMany({
          where: {
            clientId,
            customerCompanyId: t.customerCompanyId,
            OR: [
              { productId: t.productId, moduleId: null },
              ...(t.moduleId ? [{ productId: t.productId, moduleId: t.moduleId }] : []),
              { productId: null, moduleId: null }, // the client's default consultants
            ],
          },
          select: { userId: true, productId: true, moduleId: true, isPrimary: true },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.customerCompanyProduct.findFirst({
          where: { customerCompanyId: t.customerCompanyId, productId: t.productId },
          select: { productManagerId: true },
        }),
      ]);
      const tier = (r: { productId: string | null; moduleId: string | null }) =>
        !r.productId ? 2 : r.moduleId ? 0 : 1; // module rows · product rows · defaults
      const sorted = [...rows].sort(
        (a, b) => tier(a) - tier(b) || Number(b.isPrimary) - Number(a.isPrimary),
      ); // stable, so createdAt order holds within a tier
      ordered = [...sorted.map((r) => r.userId), ...(cp?.productManagerId ? [cp.productManagerId] : [])];
    } else {
      // Internal ticket: no client, so no client consultants or project manager.
      const catalogue = t.moduleId
        ? await this.prisma.moduleConsultant.findMany({ where: { moduleId: t.moduleId }, select: { userId: true }, orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] })
        : await this.prisma.productConsultant.findMany({ where: { productId: t.productId }, select: { userId: true }, orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] });
      ordered = catalogue.map((r) => r.userId);
    }
    ordered = [...new Set(ordered)];

    const users = await this.prisma.user.findMany({
      where: {
        clientId,
        customerCompanyId: null,
        OR: [{ id: { in: ordered }, isActive: true }, { id: { in: holders } }],
      },
      select,
    });
    const rank = new Map(ordered.map((id, i) => [id, i]));
    // Listed people in priority order; a current holder outside every tier last.
    return users.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || byName(a, b));
  }

  // ---- Resolution ----------------------------------------------------------

  async setResolution(
    id: string,
    clientId: string,
    dto: { resolution?: string; ticketStatus?: string },
    actorId: string,
    viewer: TicketViewer,
  ) {
    const ticket = await this.findOne(id, clientId, viewer);
    await this.assertMayResolve(ticket, clientId, viewer);
    if (!(await isTickedTechLead(this.prisma, clientId, ticket, viewer.id))) await this.assertNotTechTeam(ticket, clientId, viewer);
    // It writes the status too, so on a Closed ticket it would pull it back to
    // Resolved — the same freeze as the status dropdown.
    {
      const now = await this.statusLabel(clientId, ticket.ticketStatus);
      if (FINAL_STATUS_LABELS.includes(now)) {
        throw new BadRequestException('This ticket is finished — it cannot be resolved');
      }
    }
    await this.assertNotClosed(ticket, clientId, viewer);
    // Editing the notes on an already-resolved ticket is not a new resolution —
    // it must not re-notify the client.
    const wasResolved = !!ticket.resolvedAt;
    // Resolving (or moving the status) is the client's configured closers' call —
    // asked first, so the refusal names who may; editing a resolved ticket's notes is not.
    if (!wasResolved || (dto.ticketStatus || 'Resolved') !== ticket.ticketStatus) {
      await this.assertMayFinish(ticket, clientId, viewer);
    }
    // Only on the way in — editing the notes of a ticket resolved before this
    // rule existed must not be blocked by it.
    if (!wasResolved) {
      await this.assertTasksComplete(id, 'resolved');
      await assertTicketTransportsDone(this.prisma, id);
      await this.assertTimeLogged(ticket, 'resolved');
      this.assertResolutionNotes(dto.resolution, 'resolved');
    }
    const resolvedStatus = dto.ticketStatus || 'Resolved';
    // This endpoint takes a status, so it is a second door into Closed — same rule.
    if ((await this.statusLabel(clientId, resolvedStatus)) === 'closed') {
      this.assertStaffMayClose(ticket);
    }
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        resolution: dto.resolution,
        resolvedAt: ticket.resolvedAt ?? new Date(),
        resolvedById: ticket.resolvedById ?? actorId,
        ticketStatus: resolvedStatus,
        ...(resolvedStatus !== ticket.ticketStatus && { statusChangedAt: new Date() }),
        // Resolved straight from waiting on the client: the paused clock resumes.
        ...this.slaResume(ticket),
        updatedBy: actorId,
      },
    });
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'RESOLVED',
      summary: wasResolved ? 'Resolution updated' : 'Ticket resolved',
    });
    if (!wasResolved) {
      await this.notifyResolved(updated, clientId, actorId);
    }
    return updated;
  }

  /**
   * The client confirms the resolution — the one customer-side transition that
   * closes a ticket. findOne() has already scoped the ticket to the viewer's
   * tenant and customer company (and, for an employee, to the tickets they raised),
   * and CustomerContactGuard keeps staff out of this route entirely.
   */
  async acknowledge(id: string, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    // `acknowledgedAt` is the duplicate guard — one acknowledgement per resolution.
    if (ticket.acknowledgedAt) {
      throw new BadRequestException('This ticket has already been acknowledged');
    }
    const label = await this.statusLabel(clientId, ticket.ticketStatus);
    if (label === 'closed' || ticket.closedDate) {
      throw new BadRequestException('This ticket is already closed');
    }
    if (label !== 'resolved') {
      throw new BadRequestException('Only a resolved ticket can be acknowledged');
    }
    // No time check here: the ticket cleared it on the way into Resolved, and the
    // client has neither the ability nor the standing to log our hours.
    const now = new Date();
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        acknowledgedAt: now,
        acknowledgedById: actorId,
        ticketStatus: await this.closedStatusValue(clientId),
        statusChangedAt: now,
        closedDate: now,
        updatedBy: actorId,
      },
    });
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'ACKNOWLEDGED',
      summary: 'Resolution acknowledged by the client',
    });
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'CLOSED',
      summary: 'Ticket closed on client acknowledgement',
    });
    await this.notifyClosed(clientId, updated, actorId, 'ACKNOWLEDGED');
    return updated;
  }

  /**
   * Close every client ticket whose resolution has sat unacknowledged past the
   * tenant's window (`Client.ticketAutoCloseDays`, default 3). Silence reads as
   * acceptance — without this a resolved ticket nobody signs off stays open
   * forever, since only the client may close it (see `assertStaffMayClose`).
   * Internal tickets are skipped: they have no client to ask and staff close
   * them directly.
   *
   * Reopening is untouched — that window is measured from `resolvedAt` and is
   * independent of the close, so a client who comes back inside it can still
   * send the ticket back. Run by `TicketAutoCloseService` on a timer; every
   * failure is per-ticket so one bad row can't stop the sweep.
   */
  async autoCloseUnacknowledged() {
    const clients = await this.prisma.client.findMany({
      select: { id: true, ticketAutoCloseDays: true },
    });
    let closed = 0;
    for (const client of clients) {
      const days = client.ticketAutoCloseDays ?? DEFAULT_AUTO_CLOSE_DAYS;
      const cutoff = new Date(Date.now() - days * DAY_MS);
      const candidates = await this.prisma.ticket.findMany({
        where: {
          clientId: client.id,
          customerCompanyId: { not: null },
          resolvedAt: { not: null, lte: cutoff },
          acknowledgedAt: null,
          closedDate: null,
        },
        select: {
          id: true,
          ticketNumber: true,
          subject: true,
          ticketStatus: true,
          requestorUserId: true,
          requestorEmail: true,
          requestorName: true,
          customerCompanyId: true,
          resolvedById: true,
          productId: true,
        },
      });
      if (candidates.length === 0) continue;
      // `resolvedAt` alone doesn't prove the ticket is still resolved — moving it
      // back to In Progress leaves the stamp in place — so the live status has to
      // agree before we close anything.
      const resolvedValues = await this.resolvedStatusValues(client.id);
      const due = candidates.filter((t) => resolvedValues.has(t.ticketStatus));
      if (due.length === 0) continue;
      const closedStatus = await this.closedStatusValue(client.id);

      for (const ticket of due) {
        try {
          const now = new Date();
          await this.prisma.ticket.update({
            where: { id: ticket.id },
            data: { ticketStatus: closedStatus, statusChangedAt: now, closedDate: now },
          });
          await this.activity.log({
            ticketId: ticket.id,
            actorName: 'System',
            type: 'CLOSED',
            summary: `Ticket closed automatically — the resolution went unacknowledged for ${days} day(s)`,
          });
          await this.notifyClosed(client.id, ticket, null, 'AUTO', days);
          closed += 1;
        } catch (err) {
          this.logger.error(
            `Auto-close failed for ${ticket.ticketNumber}`,
            err instanceof Error ? err.stack : String(err),
          );
        }
      }
    }
    return { closed };
  }

  /**
   * 10. Ticket Closed — by the client's acknowledgement, by the auto-close
   * sweep (`days` = its window), or by staff closing an internal ticket. Who
   * hears of it is the Email Configuration; this says it per audience.
   */
  private async notifyClosed(
    clientId: string,
    ticket: NotifyTicket,
    actorId: string | null,
    how: 'ACKNOWLEDGED' | 'AUTO' | 'STAFF',
    days = 0,
  ) {
    const n = ticket.ticketNumber;
    const label = `${n} — ${ticket.subject}`;
    const auto: EventBell = {
      type: 'TICKET_CLOSED', title: 'Ticket closed automatically',
      body: `${label} was resolved more than ${days} day(s) ago and had no acknowledgement, so it has been closed.`,
    };
    await this.fireEvent(clientId, 'TICKET_CLOSED', {
      ticket, actorId,
      variant: how === 'ACKNOWLEDGED' ? 'acknowledged' : how === 'AUTO' ? 'auto' : 'staff',
      vars: { days: String(days) },
      bell: {
        agent:
          how === 'ACKNOWLEDGED'
            ? { type: 'TICKET_ACKNOWLEDGED', title: 'Resolution acknowledged', body: `The client acknowledged ${label}. The ticket is now closed.` }
            : how === 'AUTO' ? auto : { type: 'TICKET_CLOSED', title: 'Ticket closed', body: label },
        client: how === 'AUTO' ? auto : { type: 'TICKET_CLOSED', title: 'Ticket closed', body: `${label} has been closed.` },
        PROJECT_MANAGER: {
          type: 'PM_TICKET_CLOSED', title: 'Ticket closed',
          body: how === 'ACKNOWLEDGED' ? `${label} · acknowledged by the client`
            : how === 'AUTO' ? `${label} · closed automatically, unacknowledged` : label,
        },
        staff: how === 'AUTO' ? auto : { type: 'TICKET_CLOSED', title: 'Ticket closed', body: label },
      },
    });
  }

  /**
   * A client's ticket closes only when that client acknowledges the resolution:
   * staff resolve it, the client signs off (see acknowledge()). Internal tickets —
   * no customer company on them — keep the direct staff close.
   */
  /**
   * Who may finish a client's ticket — Resolved, Rejected, Duplicate or Closed —
   * as configured on the client screen (`CustomerCompany.ticketClosers`). An
   * unconfigured client and an internal ticket keep the old rule: anyone who
   * may work the ticket. Ticket status only; task statuses are not gated here.
   */
  private async assertMayFinish(
    ticket: { id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    clientId: string,
    viewer: TicketViewer,
  ) {
    const { allowed, closers } = await mayFinishTicket(this.prisma, clientId, ticket, viewer);
    if (!allowed) throw new ForbiddenException(closersMessage(closers));
  }

  private assertStaffMayClose(ticket: { customerCompanyId: string | null }) {
    if (ticket.customerCompanyId) {
      throw new BadRequestException(
        'This ticket belongs to a client, so only their acknowledgement can close it. Mark it Resolved instead — the client is notified and closes it by acknowledging the resolution.',
      );
    }
  }

  /**
   * Resolving or closing a ticket requires time on it. Worklogs are what feed the
   * customer's support-hours pool and the AMC draw-down, so a ticket signed off
   * with an empty timesheet silently under-bills the contract.
   */
  private async assertTimeLogged(
    ticket: { id: string; chargeByEstimate: boolean; customerCompanyId: string | null; estimatedHours: unknown },
    action: 'resolved' | 'closed',
    estimate: unknown = ticket.estimatedHours,
  ) {
    // A ticket charged by its estimate needs the estimate instead — it is what the
    // client's pool is billed; logging time on it is optional (client request).
    // Internal tickets have no pool, so nothing is required of them.
    if (ticket.chargeByEstimate) {
      if (ticket.customerCompanyId && estimate == null) {
        throw new BadRequestException(`Set the estimated hours on the Details tab before marking this ticket ${action}`);
      }
      return;
    }
    const ticketId = ticket.id;
    const totals = await this.prisma.ticketWorklog.aggregate({
      where: { ticketId },
      _sum: { hours: true },
    });
    // Time on the ticket is required only while it has none at all: hours booked
    // anywhere on it (its tasks included), or a technical task raised on it, make
    // the Resolution tab's own time optional (client request).
    if (!(Number(totals._sum.hours ?? 0) > 0) && !(await this.hasTechnicalTask(ticketId))) {
      throw new BadRequestException(
        `Log the time spent on this ticket before marking it ${action}`,
      );
    }
  }

  /** Whether any technical task (category or Tech-labelled) has been raised on the ticket. */
  private async hasTechnicalTask(ticketId: string): Promise<boolean> {
    return !!(await this.prisma.ticketTask.findFirst({
      where: { ticketId, OR: [{ technicalAssistance: true }, { techAssistanceId: { not: null } }] },
      select: { id: true },
    }));
  }

  /**
   * A ticket cannot be signed off while work on it is still outstanding. A task is
   * settled when it is DONE or explicitly CANCELLED — cancelling is the honest way
   * to clear a task that turned out not to be needed, rather than ticking it done
   * or deleting the record. A ticket with no tasks is unaffected.
   */
  private async assertTasksComplete(ticketId: string, action: 'resolved' | 'closed' | 'rejected') {
    // A ticked technical assistance category does not block (client request): the
    // tick only raises a technical task and marks that help was needed. Its tasks
    // are counted below like every other task.
    const open = await this.prisma.ticketTask.count({
      where: { ticketId, status: { notIn: TICKET_READY_TASK_STATUSES } },
    });
    if (open > 0) {
      throw new BadRequestException(
        `${open} task${open === 1 ? ' is' : 's are'} still open on this ticket — complete or cancel ${open === 1 ? 'it' : 'them'} before marking it ${action}`,
      );
    }
    // Every finished task is then acknowledged by the ticket side (client request).
    const unacknowledged = await this.prisma.ticketTask.count({ where: { ticketId, acknowledgedAt: null } });
    if (unacknowledged > 0) {
      throw new BadRequestException(
        `${unacknowledged} task${unacknowledged === 1 ? ' is' : 's are'} not acknowledged yet — tick ${unacknowledged === 1 ? 'it' : 'them'} on the Tasks tab and click Acknowledge before marking the ticket ${action}`,
      );
    }
  }

  /** Duplicate is refused once any task — technical assistance included — exists on the ticket. */
  /**
   * Whether the ticket has ever been resolved: resolved now, reopened since (a
   * reopen only follows a resolve), or a resolve in its History — the last covers
   * a ticket moved back out of Resolved before that move became a reopen.
   */
  private async everResolved(ticket: { id: string; resolvedAt: Date | null; reopenedCount: number }) {
    if (ticket.resolvedAt || ticket.reopenedCount > 0) return true;
    return !!(await this.prisma.ticketActivity.findFirst({
      where: { ticketId: ticket.id, type: 'RESOLVED' }, select: { id: true },
    }));
  }

  /** The tickets a Duplicate may point to: the same client's (or other internal ones), not itself, not a Duplicate. */
  private async duplicateCandidateWhere(ticket: { id: string; customerCompanyId: string | null }, clientId: string) {
    const dupValues = (await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: 'ticketStatus' }, select: { value: true, label: true },
    })).filter((o) => (o.label ?? o.value).trim().toLowerCase() === DUPLICATE_LABEL).map((o) => o.value);
    return {
      clientId,
      customerCompanyId: ticket.customerCompanyId,
      id: { not: ticket.id },
      ticketStatus: { notIn: dupValues },
    } satisfies Prisma.TicketWhereInput;
  }

  /** Validates the original a Duplicate names (client request): required, same client. */
  private async duplicateTarget(ticket: { id: string; customerCompanyId: string | null }, clientId: string, duplicateOfId?: string) {
    if (!duplicateOfId) throw new BadRequestException('Pick the ticket this one duplicates');
    const original = await this.prisma.ticket.findFirst({
      // AND, not a spread: the candidate rule's own `id: { not: … }` must survive.
      where: { AND: [await this.duplicateCandidateWhere(ticket, clientId), { id: duplicateOfId }] },
      select: { id: true, ticketNumber: true },
    });
    if (!original) {
      throw new BadRequestException("The original must be another of this client's tickets, not itself marked Duplicate");
    }
    return original;
  }

  /** The Duplicate picker's options: the same client's tickets, newest first. */
  async duplicateCandidates(id: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    return this.prisma.ticket.findMany({
      where: await this.duplicateCandidateWhere(ticket, clientId),
      select: { id: true, ticketNumber: true, subject: true },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
  }

  private async assertNoTasks(ticketId: string, as: 'Duplicate' | 'Rejected') {
    const [tasks, tech] = await Promise.all([
      this.prisma.ticketTask.count({ where: { ticketId } }),
      this.prisma.ticketTechAssistance.count({ where: { ticketId } }),
    ]);
    if (tasks > 0 || tech > 0) {
      throw new BadRequestException(
        `This ticket already has tasks or technical assistance — it cannot be marked ${as}`,
      );
    }
  }

  /**
   * A ticket cannot be signed off with nothing said about how. The notes are what
   * the client is asked to acknowledge, and what they judge a reopen on, so an
   * empty resolution makes the whole acknowledge/close loop meaningless.
   */
  private assertResolutionNotes(
    resolution: string | null | undefined,
    action: 'resolved' | 'closed',
  ) {
    if (!resolution?.trim()) {
      throw new BadRequestException(
        `Write a resolution message before marking this ticket ${action}`,
      );
    }
  }

  /**
   * The meaning of a status *value* for this tenant. Statuses are tenant-configurable
   * picklist rows, so match on the option's label and fall back to the raw value —
   * the same rule the closed-date stamp has always used.
   */
  private async statusLabel(clientId: string, value: string) {
    const option = await this.prisma.picklistOption.findFirst({
      where: { clientId, listKey: 'ticketStatus', value },
    });
    return (option?.label ?? value).trim().toLowerCase();
  }

  /**
   * The same lookup as `statusLabel()` but keeping the tenant's own casing, for
   * text a person reads. `statusLabel()` lower-cases because it is compared
   * against literals like 'resolved'; an audit line must not shout the result of
   * that back at the reader.
   */
  private async statusDisplay(clientId: string, value: string) {
    const option = await this.prisma.picklistOption.findFirst({
      where: { clientId, listKey: 'ticketStatus', value },
    });
    return (option?.label ?? value).trim();
  }

  /**
   * Every status *value* this tenant treats as "Resolved" — the auto-close sweep
   * checks membership per ticket, so it reads the list once instead of hitting
   * `statusLabel()` for each row.
   */
  private async resolvedStatusValues(clientId: string) {
    const options = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: 'ticketStatus' },
      select: { value: true, label: true },
    });
    const values = options
      .filter((o) => (o.label ?? o.value).trim().toLowerCase() === 'resolved')
      .map((o) => o.value);
    // A tenant with no picklist row still uses the seeded literal.
    return new Set(values.length ? values : ['Resolved']);
  }

  /** This tenant's own "Closed" status value, falling back to the seeded 'Closed'. */
  private async closedStatusValue(clientId: string) {
    const options = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: 'ticketStatus', isActive: true },
      orderBy: { sortOrder: 'asc' },
      select: { value: true, label: true },
    });
    return (
      options.find((o) => (o.label ?? o.value).trim().toLowerCase() === 'closed')?.value ?? 'Closed'
    );
  }

  /**
   * Every status *value* this tenant treats as settled — Resolved, Closed or
   * Rejected. A ticket in one of these does not make its holder busy for ticket
   * routing. Matched by LABEL with the seeded literal as a per-label fallback,
   * the same way `resolvedStatusValues` / `closedStatusValue` do; it deliberately
   * overlaps both rather than replacing them, since those two have their own
   * callers and their own shapes (a Set, and one active value in sortOrder).
   *
   * Inactive options are included on purpose: a status retired after tickets were
   * closed under it must still read as settled. 'Rejected' is appended
   * unconditionally because `reject()` and `rejectByCustomerAdmin()` write that
   * literal directly instead of resolving the picklist.
   */
  async settledStatusValues(clientId: string): Promise<string[]> {
    const options = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: 'ticketStatus' },
      select: { value: true, label: true },
    });
    const byLabel = (want: string, fallback: string) => {
      const hits = options
        .filter((o) => (o.label ?? o.value).trim().toLowerCase() === want)
        .map((o) => o.value);
      return hits.length ? hits : [fallback];
    };
    return [...new Set([
      ...byLabel('resolved', 'Resolved'),
      ...byLabel('closed', 'Closed'),
      ...byLabel('rejected', 'Rejected'),
      ...byLabel('duplicate', 'Duplicate'),
      ...byLabel(AWAITING_SAP_STATUS, 'Currently Not Feasible - Awaiting from SAP'),
      'Rejected',
    ])];
  }

  /**
   * The routing pass's chooser (built once, three queries, never a count per
   * candidate): given one step's candidates in priority order, the active user
   * of this tenant holding the fewest open tickets below the organization's
   * `ticketMaxOpenPerAgent` (null = no limit), the earlier one on a tie. A
   * ticket counts towards its agent unless its status is one of
   * `FREE_STATUS_LABELS` (On Hold, the Awaiting ones, Approval Pending,
   * Resolved, Closed, Rejected), matched on the tenant's picklist label.
   *
   * The active check is `clientId + isActive` alone. Narrowing it with
   * `customerCompanyId: null` looks tighter but would silently make a mis-seeded
   * staff row permanently unassignable, with no error to explain it.
   */
  private async agentPicker(clientId: string): Promise<AgentPicker> {
    const [org, statusOpts] = await Promise.all([
      this.prisma.client.findUnique({ where: { id: clientId }, select: { ticketMaxOpenPerAgent: true } }),
      this.prisma.picklistOption.findMany({ where: { clientId, listKey: 'ticketStatus' }, select: { value: true, label: true } }),
    ]);
    const isFree = (s: string) => FREE_STATUS_LABELS.includes(s.trim().toLowerCase());
    // Picklist values whose label means free, plus 'Rejected', which `reject()`
    // writes directly whether or not an option carries it.
    const free = [...new Set([...statusOpts.filter((o) => isFree(o.label ?? o.value)).map((o) => o.value), 'Rejected'])];
    const [active, held] = await Promise.all([
      this.prisma.user.findMany({ where: { clientId, isActive: true }, select: { id: true } }),
      this.prisma.ticketTechnician.groupBy({
        by: ['userId'],
        where: { ticket: { clientId, ticketStatus: { notIn: free } } },
        _count: { _all: true },
      }),
    ]);
    const activeIds = new Set(active.map((u) => u.id));
    const load = new Map(held.map((h) => [h.userId, h._count._all]));
    const max = org?.ticketMaxOpenPerAgent ?? null;
    return (candidates) => pickLeastLoaded(candidates, (id) => load.get(id) ?? 0, (id) => activeIds.has(id), max);
  }

  /**
   * When an unacknowledged resolution will close itself. Only a client ticket
   * that is resolved, unacknowledged and still open has a date — everything else
   * returns null, so the ticket screen shows the deadline exactly when the sweep
   * in `autoCloseUnacknowledged()` would act on it.
   */
  private async autoCloseWindow(
    clientId: string,
    ticket: {
      resolvedAt: Date | null;
      acknowledgedAt: Date | null;
      closedDate: Date | null;
      customerCompanyId: string | null;
    },
  ) {
    const client = await this.prisma.client.findUnique({
      where: { id: clientId },
      select: { ticketAutoCloseDays: true },
    });
    const days = client?.ticketAutoCloseDays ?? DEFAULT_AUTO_CLOSE_DAYS;
    const waiting =
      !!ticket.customerCompanyId && !!ticket.resolvedAt && !ticket.acknowledgedAt && !ticket.closedDate;
    if (!waiting) return { days, at: null };
    return { days, at: new Date(ticket.resolvedAt!.getTime() + days * DAY_MS) };
  }

  /**
   * The tenant's reopen window and where a given resolution sits inside it.
   * An unresolved ticket has no deadline and is always reopenable (the button is
   * hidden anyway); a resolved one stops being reopenable `windowDays` after
   * `resolvedAt`. Shape is shared by the enforcement in `reopen()` and the
   * `findOne()` projection the ticket screen renders from, so both agree. This is
   * purely about *time* — who may reopen is a separate rule (customer side only).
   */
  private async reopenWindow(clientId: string, resolvedAt?: Date | null, reopenedCount = 0) {
    const client = await this.prisma.client.findUnique({
      where: { id: clientId },
      select: { ticketReopenWindowDays: true, ticketMaxReopens: true },
    });
    const windowDays = client?.ticketReopenWindowDays ?? DEFAULT_REOPEN_WINDOW_DAYS;
    // The tenant's cap on reopens per ticket. Counted off `reopenedCount`, which
    // every reopen (direct or an approved request) increments.
    const maxReopens = client?.ticketMaxReopens ?? DEFAULT_MAX_REOPENS;
    const limitReached = reopenedCount >= maxReopens;
    if (!resolvedAt) return { windowDays, reopenDeadline: null, windowOpen: true, maxReopens, limitReached };
    const reopenDeadline = new Date(resolvedAt.getTime() + windowDays * DAY_MS);
    return { windowDays, reopenDeadline, windowOpen: Date.now() <= reopenDeadline.getTime(), maxReopens, limitReached };
  }

  /** Refuses a reopen once the ticket has used up the tenant's allowance. */
  private assertReopensLeft(window: { maxReopens: number; limitReached: boolean }) {
    if (window.limitReached) {
      throw new BadRequestException(
        `This ticket has already been reopened the maximum of ${window.maxReopens} time${window.maxReopens === 1 ? '' : 's'}. Please create a new ticket instead.`,
      );
    }
  }

  async reopen(
    id: string,
    clientId: string,
    dto: { reason?: string },
    actorId: string,
    viewer: TicketViewer,
  ) {
    const ticket = await this.findOne(id, clientId, viewer);
    // A customer's ticket is never reopened directly: the client *asks*
    // (`requestReopen`) and the project manager or an Admin decides. Only an
    // internal ticket — no client to ask — is reopened here, by staff, the same
    // way internal tickets keep the direct close.
    if (ticket.customerCompanyId) {
      throw new ForbiddenException(
        isCustomerSide(viewer)
          ? 'Use Request reopen on the ticket instead.'
          : 'Only the client can ask to reopen their own ticket. Raise a new ticket if the issue needs more work.',
      );
    }
    // Only a ticket that is actually settled can come back — reopening one that is
    // still being worked would just burn one of its reopens.
    const liveLabel = await this.statusLabel(clientId, ticket.ticketStatus);
    if (!ticket.resolvedAt || (liveLabel !== 'resolved' && liveLabel !== 'closed')) {
      throw new BadRequestException('Only a resolved or closed ticket can be reopened');
    }
    // A resolved ticket only stays reopenable for the tenant's window; after that
    // the issue is a fresh ticket, not a revival of an old one.
    const window = await this.reopenWindow(clientId, ticket.resolvedAt, ticket.reopenedCount);
    if (!window.windowOpen) {
      throw new BadRequestException(
        `This ticket was resolved more than ${window.windowDays} days ago and can no longer be reopened. Please create a new ticket instead.`,
      );
    }
    this.assertReopensLeft(window);
    // Why it's coming back is the whole point of the action — the agents get it
    // as a notification and the history keeps it.
    const reason = dto?.reason?.trim();
    if (!reason) {
      throw new BadRequestException('Tell us why this ticket needs to be reopened');
    }
    // An internal ticket is reopened directly by an Admin only; anyone else on
    // staff asks (`requestReopen`) and an Admin approves — the same gate a
    // client's ticket has, with the Admins as the deciders.
    if (!isAdmin(viewer)) {
      throw new ForbiddenException('Send a reopen request instead — an Admin approves it before the ticket reopens.');
    }
    return this.applyReopen(ticket, clientId, reason, actorId, actorId);
  }

  /**
   * The reopen itself, shared by a staff reopen of an internal ticket and an
   * approved reopen request. `reopenedById` is who asked for it (shown on the
   * ticket); `actorId` is who made it happen (and gets no notification).
   */
  private async applyReopen(
    ticket: NotifyTicket & { ticketStatus: string },
    clientId: string,
    reason: string,
    reopenedById: string,
    actorId: string,
    extra: Prisma.TicketUpdateInput = {},
  ) {
    const id = ticket.id;
    const reopenStatus = await this.reopenedStatus(clientId);
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        resolvedAt: null,
        resolvedById: null,
        closedDate: null,
        // Clear the sign-off too: the next resolution needs its own acknowledgement,
        // and a stale stamp would make the duplicate guard reject it forever.
        acknowledgedAt: null,
        acknowledgedById: null,
        ticketStatus: reopenStatus,
        statusChangedAt: new Date(),
        reopenedCount: { increment: 1 },
        reopenReason: reason,
        reopenedAt: new Date(),
        reopenedById,
        updatedBy: actorId,
        ...extra,
      },
    });
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'REOPENED',
      summary: `Ticket reopened: ${reason}`,
    });
    // The people who worked it need to know it's back, and why.
    await this.notifyReopened(clientId, ticket, reason, reopenedById, actorId);
    return updated;
  }

  /**
   * The status a reopened ticket lands in (client request): the tenant's
   * `Reopened` value, so reopened work can be filtered and counted on its own.
   * Added to the Ticket Status list on first use if the tenant lacks it (placed
   * just after the first status, never before it, since creation takes the
   * first). An admin who deactivated it gets the old behaviour — the first
   * active status. Keyed on the value, so renaming its label is fine.
   */
  private async reopenedStatus(clientId: string) {
    const where = { clientId, listKey: 'ticketStatus' };
    const existing = await this.prisma.picklistOption.findFirst({ where: { ...where, value: REOPENED_STATUS } });
    const first = () =>
      this.prisma.picklistOption.findFirst({ where: { ...where, isActive: true }, orderBy: { sortOrder: 'asc' } });
    if (existing) return existing.isActive ? REOPENED_STATUS : ((await first())?.value ?? 'Open');
    const head = await first();
    try {
      await this.prisma.picklistOption.create({
        data: { ...where, value: REOPENED_STATUS, label: REOPENED_STATUS, sortOrder: (head?.sortOrder ?? 0) + 1 },
      });
    } catch (e) {
      // Two reopens racing to add it: the other one won, which is all we need.
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
    return REOPENED_STATUS;
  }

  /**
   * 9. Ticket Reopened — by an Admin directly (internal tickets), or on an
   * approved reopen request (`reopenedById` = who asked). Who hears of it is
   * the Email Configuration; this says it per audience. Never throws.
   */
  private async notifyReopened(
    clientId: string,
    ticket: NotifyTicket & { ticketStatus: string },
    reason: string,
    reopenedById: string,
    actorId: string,
  ) {
    try {
      const n = ticket.ticketNumber;
      const label = `${n} — ${ticket.subject}`;
      const [actor, asker] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true, customerCompanyId: true } }),
        reopenedById !== actorId
          ? this.prisma.user.findUnique({ where: { id: reopenedById }, select: { username: true, name: true, customerCompanyId: true } })
          : null,
      ]);
      const by = actor ? displayName(actor) : 'an admin';
      // A client's reopen is their own act (no approval), so the actor *is* the client.
      const how = asker
        ? `at ${asker.customerCompanyId ? "the client's" : `${displayName(asker)}'s`} request (approved by ${by})`
        : actor?.customerCompanyId ? `by the client (${by})` : `by ${by}`;
      const byClient = !!(asker ?? actor)?.customerCompanyId;
      // The status it was in before the reopen — the agents' email shows it.
      const previousStatus = await this.statusDisplay(clientId, ticket.ticketStatus);
      const bell: EventBell = {
        type: 'TICKET_REOPENED', title: byClient ? 'Ticket reopened by the client' : 'Ticket reopened',
        body: `${label}. Reason: ${reason}`,
      };
      await this.fireEvent(clientId, 'TICKET_REOPENED', {
        ticket, actorId,
        vars: { reopenedBy: how, reason },
        extraFacts: { previousStatus },
        bell: {
          agent: bell,
          staff: bell,
          client: { type: 'TICKET_REOPENED', title: 'Ticket reopened', body: `${label} is open again.` },
          PROJECT_MANAGER: { type: 'PM_TICKET_REOPENED', title: 'Ticket reopened', body: `${label} · ${reason}` },
        },
      });
    } catch (err) {
      this.logger.error(`Failed to announce the reopen of ${ticket.ticketNumber}`, err instanceof Error ? err.stack : String(err));
    }
  }

  // ---- Reopen requests: the client asks, the project manager (or an Admin) decides ----

  /**
   * Who decides a reopen of this ticket: the project manager set on the client's
   * product (`CustomerCompanyProduct.productManagerId`), if they are still an
   * active member of staff. Null means nobody is set, and the tenant Admins decide.
   */
  private async reopenApproverFor(
    clientId: string,
    ticket: { customerCompanyId: string | null; productId: string | null },
  ): Promise<string | null> {
    if (!ticket.customerCompanyId || !ticket.productId) return null;
    const link = await this.prisma.customerCompanyProduct.findFirst({
      where: { customerCompanyId: ticket.customerCompanyId, productId: ticket.productId, customerCompany: { clientId } },
      select: { productManager: { select: { id: true, isActive: true, clientId: true, customerCompanyId: true } } },
    });
    const pm = link?.productManager;
    return pm && pm.isActive && pm.clientId === clientId && !pm.customerCompanyId ? pm.id : null;
  }

  /**
   * A customer ticket went live with no agent — auto-assignment is off for the
   * client, or every consultant was busy. The client product's project manager
   * assigns it, so they get a bell **and an email** (client request; the
   * project manager's other ticket events stay bell-only). The Admins keep their
   * ordinary "New ticket created" bell. Skipped with no project manager, or when
   * they are in `skip` (the actor). Never throws.
   */
  private async alertProjectManagerUnassigned(
    clientId: string,
    t: { id: string; ticketNumber: string; subject: string; customerCompanyId: string | null; productId: string | null },
    reason: string,
    skip: (string | null | undefined)[] = [],
  ) {
    try {
      const pmId = await this.reopenApproverFor(clientId, t);
      if (!pmId || skip.includes(pmId)) return;
      const [pm, company] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: pmId }, select: { username: true, name: true, email: true } }),
        t.customerCompanyId
          ? this.prisma.customerCompany.findUnique({ where: { id: t.customerCompanyId }, select: { name: true } })
          : null,
      ]);
      await this.notifications.notify({
        clientId, userId: pmId, type: 'PM_TICKET_UNASSIGNED', ticketId: t.id,
        title: 'Ticket needs an agent',
        body: `${t.ticketNumber} — ${t.subject} · unassigned: ${reason}`,
      });
      if (pm) {
        await this.mailEach(
          clientId,
          t,
          [pm],
          { event: 'TICKET_NEEDS_AGENT', recipient: 'PROJECT_MANAGER', vars: { company: company?.name, reason } },
          `the unassigned alert for ${t.ticketNumber}`,
        );
      }
    } catch (err) {
      this.logger.error(`Failed to alert the project manager of unassigned ${t.ticketNumber}`, err instanceof Error ? err.stack : String(err));
    }
  }

  /**
   * The ticket list's Employee filter is for those who look across other
   * people's tickets: Admins, Managers, functional leads, account managers and
   * project managers. It only narrows what the list already shows them.
   */
  async offersEmployeeFilter(clientId: string, viewer: TicketViewer) {
    if (isCustomerSide(viewer)) return { allowed: false };
    if (isAdmin(viewer) || viewer.roles.includes('Manager')) return { allowed: true };
    const [accounts, products] = await Promise.all([
      this.prisma.customerCompany.count({ where: { clientId, accountManagerId: viewer.id } }),
      this.prisma.customerCompanyProduct.count({ where: { productManagerId: viewer.id, customerCompany: { clientId } } }),
    ]);
    if (accounts || products) return { allowed: true };
    return { allowed: (await headedScopes(this.prisma, clientId, viewer.id)).length > 0 };
  }

  /** The clients this user is account manager of — whose live tickets they see. */
  private async managedClients(clientId: string, userId: string) {
    const rows = await this.prisma.customerCompany.findMany({
      where: { clientId, accountManagerId: userId }, select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * The (client, product) pairs this user is project manager of — what lets them
   * open the tickets they are belled about, though they hold none of them.
   */
  private async managedProducts(clientId: string, userId: string) {
    return this.prisma.customerCompanyProduct.findMany({
      where: { productManagerId: userId, customerCompany: { clientId } },
      select: { customerCompanyId: true, productId: true },
    });
  }

  /**
   * A reopen asked for from the ticket screen's Request reopen. On a client's
   * ticket (the employee who raised it or their company admin — `findOne`
   * limits an employee to their own tickets) it **reopens at once**, no
   * approval (client request). On an internal ticket a non-Admin's request is
   * still held for an Admin (`approveReopenRequest`).
   */
  async requestReopen(id: string, clientId: string, dto: { reason?: string }, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    // Who asks: the client on their own ticket, or a non-Admin member of staff
    // on an internal one (an Admin reopens an internal ticket directly).
    if (ticket.customerCompanyId) {
      if (!isCustomerSide(viewer)) throw new ForbiddenException('Only the client can ask to reopen their own ticket');
    } else {
      if (isCustomerSide(viewer)) throw new ForbiddenException('Only the client can ask to reopen their own ticket');
      if (isAdmin(viewer)) throw new BadRequestException('As an Admin you can reopen this ticket directly');
    }
    // Read the live status, not the `resolvedAt` stamp: staff moving a Resolved
    // ticket back to In Progress leaves the stamp behind, and a request on a
    // ticket that is already being worked would burn one of its reopens.
    const liveLabel = await this.statusLabel(clientId, ticket.ticketStatus);
    if (!ticket.resolvedAt || (liveLabel !== 'resolved' && liveLabel !== 'closed')) {
      throw new BadRequestException('Only a resolved or closed ticket can be reopened');
    }
    if (ticket.reopenRequestStatus === 'PENDING') {
      throw new BadRequestException('A reopen request for this ticket is already waiting for approval');
    }
    const window = await this.reopenWindow(clientId, ticket.resolvedAt, ticket.reopenedCount);
    if (!window.windowOpen) {
      throw new BadRequestException(
        `This ticket was resolved more than ${window.windowDays} days ago and can no longer be reopened. Please create a new ticket instead.`,
      );
    }
    this.assertReopensLeft(window);
    const reason = dto?.reason?.trim();
    if (!reason) throw new BadRequestException('Tell us why this ticket needs to be reopened');

    // The client's own ticket reopens at once — no project manager or Admin
    // approval (client request). Same checks as before (live Resolved/Closed,
    // window, reopen cap, reason), then the ordinary reopen: Reopened status,
    // History, and the Reopened event, which tells the assigned agent why. Any
    // older request left on the ticket is cleared, so a stale "declined" line
    // never resurfaces on a later resolution.
    if (ticket.customerCompanyId) {
      return this.applyReopen(ticket, clientId, reason, actorId, actorId, {
        reopenRequestStatus: 'NONE',
        reopenRequestReason: null,
        reopenRequestedAt: null,
        reopenRequestedById: null,
        reopenApproverUserId: null,
        reopenDecidedAt: null,
        reopenDecidedById: null,
        reopenDecisionNote: null,
      });
    }

    // A non-Admin's request on an internal ticket still waits for an Admin.
    const approverId = await this.reopenApproverFor(clientId, ticket);
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        reopenRequestStatus: 'PENDING',
        reopenRequestReason: reason,
        reopenRequestedAt: new Date(),
        reopenRequestedById: actorId,
        reopenApproverUserId: approverId,
        reopenDecidedAt: null,
        reopenDecidedById: null,
        reopenDecisionNote: null,
        updatedBy: actorId,
      },
    });
    const approver = approverId
      ? await this.prisma.user.findUnique({ where: { id: approverId }, select: { id: true, username: true, name: true, email: true } })
      : null;
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'REOPEN_REQUESTED',
      summary: `Reopen requested, for ${approver ? `${displayName(approver)} (project manager)` : 'admin'} approval: ${reason}`,
      meta: { reason, approverUserId: approverId },
    });

    // The decider hears about it: the project manager, or every Admin when
    // there is none. Admins with a project manager in place still find it in
    // their Awaiting approval list, but are not pinged for a call that isn't theirs.
    try {
      const [requester, company] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } }),
        ticket.customerCompanyId
          ? this.prisma.customerCompany.findUnique({ where: { id: ticket.customerCompanyId }, select: { name: true } })
          : null,
      ]);
      const deciders = approver ? [approver] : await this.tenantAdmins(clientId);
      const fallback = ticket.customerCompanyId ? 'The client' : 'A member of staff';
      const who = `${requester ? displayName(requester) : fallback}${company ? ` (${company.name})` : ''}`;
      await this.notifications.notifyMany(deciders.map((d) => d.id), {
        clientId, type: 'TICKET_REOPEN_REQUESTED', ticketId: id,
        title: `Reopen approval needed · ${ticket.ticketNumber}`,
        body: `${who} asked to reopen ${ticket.subject}. Reason: ${reason}`,
      });
      await this.mailEach(
        clientId,
        ticket,
        deciders,
        { event: 'TICKET_REOPEN_REQUESTED', recipient: 'REOPEN_DECIDER', vars: { who, reason } },
        `the reopen request for ${ticket.ticketNumber}`,
      );
    } catch (err) {
      this.logger.error(`Failed to notify the reopen request for ${ticket.ticketNumber}`, err instanceof Error ? err.stack : String(err));
    }
    return updated;
  }

  /** The client takes back a reopen request nobody has decided yet. */
  async withdrawReopenRequest(id: string, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    const ownInternalRequest = !ticket.customerCompanyId && ticket.reopenRequestedById === actorId;
    if (!isCustomerSide(viewer) && !ownInternalRequest) {
      throw new ForbiddenException('Only whoever asked can withdraw this reopen request');
    }
    if (ticket.reopenRequestStatus !== 'PENDING') {
      throw new BadRequestException('There is no reopen request waiting on this ticket');
    }
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: { reopenRequestStatus: 'WITHDRAWN', reopenDecidedAt: new Date(), reopenDecidedById: actorId, updatedBy: actorId },
    });
    await this.activity.log({ ticketId: id, actorUserId: actorId, type: 'REOPEN_WITHDRAWN', summary: 'Reopen request withdrawn' });
    // Take it off the decider's plate — a bell is enough for a non-event.
    const deciders = ticket.reopenApproverUserId ? [{ id: ticket.reopenApproverUserId }] : await this.tenantAdmins(clientId);
    await this.notifications
      .notifyMany(deciders.map((d) => d.id), {
        clientId, type: 'TICKET_REOPEN_WITHDRAWN', ticketId: id,
        title: `Reopen request withdrawn · ${ticket.ticketNumber}`,
        body: `${ticket.customerCompanyId ? 'The client' : 'The requester'} no longer needs ${ticket.subject} reopened.`,
      })
      .catch((err) => this.logger.error('Failed to notify a withdrawn reopen request', err instanceof Error ? err.stack : String(err)));
    return updated;
  }

  /** The named project manager, or any tenant Admin, decides a reopen request. */
  private assertMayDecideReopen(ticket: { reopenRequestStatus: string; reopenApproverUserId: string | null }, viewer: TicketViewer) {
    if (ticket.reopenRequestStatus !== 'PENDING') {
      throw new BadRequestException('There is no reopen request waiting on this ticket');
    }
    if (!isAdmin(viewer) && ticket.reopenApproverUserId !== viewer.id) {
      throw new ForbiddenException('Only the project manager for this client product, or an Admin, can decide this request');
    }
  }

  async approveReopenRequest(id: string, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    this.assertMayDecideReopen(ticket, viewer);
    // The limit is checked again here: an Admin may have lowered it while the
    // request sat pending. The decider rejects it instead.
    if (ticket.resolvedAt && ['resolved', 'closed'].includes(await this.statusLabel(clientId, ticket.ticketStatus))) {
      this.assertReopensLeft(await this.reopenWindow(clientId, ticket.resolvedAt, ticket.reopenedCount));
    }
    const reason = ticket.reopenRequestReason ?? 'Reopen requested';
    const decided = { reopenRequestStatus: 'APPROVED', reopenDecidedAt: new Date(), reopenDecidedById: actorId };
    await this.activity.log({ ticketId: id, actorUserId: actorId, type: 'REOPEN_APPROVED', summary: 'Reopen request approved' });
    // A ticket someone already moved out of Resolved/Closed needs no reopening —
    // the request is simply recorded as approved, and no reopen is counted.
    const liveLabel = await this.statusLabel(clientId, ticket.ticketStatus);
    const stillSettled = !!ticket.resolvedAt && (liveLabel === 'resolved' || liveLabel === 'closed');
    const updated = stillSettled
      ? await this.applyReopen(ticket, clientId, reason, ticket.reopenRequestedById ?? actorId, actorId, decided)
      : await this.prisma.ticket.update({ where: { id }, data: { ...decided, updatedBy: actorId } });
    await this.notifyReopenDecision(clientId, ticket, 'APPROVED', actorId, null);
    return updated;
  }

  async rejectReopenRequest(id: string, clientId: string, dto: { reason?: string }, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    this.assertMayDecideReopen(ticket, viewer);
    const note = dto?.reason?.trim();
    if (!note) throw new BadRequestException('Say why the reopen request is rejected — whoever asked sees this');
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        reopenRequestStatus: 'REJECTED', reopenDecidedAt: new Date(), reopenDecidedById: actorId,
        reopenDecisionNote: note, updatedBy: actorId,
      },
    });
    await this.activity.log({
      ticketId: id, actorUserId: actorId, type: 'REOPEN_REJECTED',
      summary: `Reopen request rejected: ${note}`, meta: { reason: note },
    });
    await this.notifyReopenDecision(clientId, ticket, 'REJECTED', actorId, note);
    return updated;
  }

  /**
   * Tell the client who asked how their reopen request was decided (bell and
   * email). On approval the assigned agent also gets an email of their own — the
   * bells to agents and Admins are `applyReopen`'s. Never throws.
   */
  private async notifyReopenDecision(
    clientId: string,
    ticket: {
      id: string; ticketNumber: string; subject: string; reopenRequestedById: string | null;
      reopenRequestReason: string | null; technicians: { user: { id: string } }[];
      customerCompanyId: string | null; ticketStatus: string;
    },
    decision: 'APPROVED' | 'REJECTED',
    actorId: string,
    note: string | null,
  ) {
    const approved = decision === 'APPROVED';
    try {
      const [requester, decider] = await Promise.all([
        ticket.reopenRequestedById
          ? this.prisma.user.findUnique({ where: { id: ticket.reopenRequestedById }, select: { id: true, username: true, name: true, email: true } })
          : null,
        this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } }),
      ]);
      const by = decider ? displayName(decider) : 'your provider';
      if (requester) {
        await this.notifications
          .notify({
            clientId, userId: requester.id, type: approved ? 'TICKET_REOPEN_APPROVED' : 'TICKET_REOPEN_REJECTED', ticketId: ticket.id,
            title: `Reopen request ${approved ? 'approved' : 'not approved'} · ${ticket.ticketNumber}`,
            body: approved ? `${by} approved it. The ticket is open again.` : `${by}: ${note ?? ''}`,
          })
          .catch((err) => this.logger.error('Failed to bell the reopen decision', err instanceof Error ? err.stack : String(err)));
        await this.mailEach(
          clientId,
          ticket,
          [requester],
          { event: 'TICKET_REOPEN_DECIDED', recipient: 'REOPEN_REQUESTER', variant: approved ? 'approved' : 'rejected', vars: { by, note } },
          `the reopen decision for ${ticket.ticketNumber}`,
        );
      }
    } catch (err) {
      this.logger.error(`Failed to notify the reopen decision for ${ticket.ticketNumber}`, err instanceof Error ? err.stack : String(err));
    }
  }

  // ---- Creation-approval gate (Admin approves/rejects customer tickets) ----

  async approve(id: string, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    if (ticket.approvalStatus !== 'PENDING') {
      throw new BadRequestException('Only tickets awaiting approval can be approved');
    }
    if (ticket.template && registersChange(ticket.template)) {
      return this.approveChangeRequest(ticket, clientId, actorId);
    }
    // The raiser and the requester hear of the approval from `notifyDecision`,
    // so 1. Created leaves the requester out rather than tell them twice.
    const updated = await this.openHeldTicket(ticket, clientId, actorId, 'Ticket approved', {
      variant: 'approved',
      skipRoles: ['REQUESTOR'],
    });
    await this.notifyDecision(clientId, { ...updated, templateName: ticket.template?.name ?? 'Ticket' }, 'APPROVED');
    return updated;
  }

  /**
   * Approving a Change Request ticket accepts the change (client request): the
   * work is done in Change Management, where its CR was registered when the
   * ticket was raised, so the ticket is resolved on the spot — no agent, no SLA
   * clock, no tasks or time, and none of the resolve gates. The client gets one
   * email, that the CR is approved (no separate Resolved notice); the ticket
   * then closes when they acknowledge it or by the auto-close sweep, and may be
   * reopened like any other.
   */
  private async approveChangeRequest(
    ticket: Awaited<ReturnType<TicketsService['findOne']>>,
    clientId: string,
    actorId: string,
  ) {
    const id = ticket.id;
    const now = new Date();
    const [resolvedStatus] = [...(await this.resolvedStatusValues(clientId))];
    const cr = await this.prisma.changeRequest.findFirst({ where: { ticketId: id, clientId }, select: { id: true, crNumber: true } });
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        approvalStatus: 'APPROVED',
        approvedById: actorId,
        approvedAt: now,
        ticketStatus: resolvedStatus,
        statusChangedAt: now,
        resolvedAt: now,
        resolvedById: actorId,
        resolution: cr
          ? `Change request approved and registered in Change Request as ${cr.crNumber}. Its progress continues there.`
          : 'Change request approved. Its progress continues in Change Request.',
        updatedBy: actorId,
      },
    });
    await this.activity.log({ ticketId: id, actorUserId: actorId, type: 'APPROVED', summary: 'Change request approved' });
    await this.activity.log({
      ticketId: id, actorUserId: actorId, type: 'RESOLVED',
      summary: `Ticket resolved — work continues in Change Request${cr ? ` as ${cr.crNumber}` : ''}`,
    });
    if (cr) {
      await logCrActivity(this.prisma, {
        clientId, changeRequestId: cr.id, actorUserId: actorId, type: 'TICKET_APPROVED',
        summary: `Approved on ticket ${ticket.ticketNumber}`,
      });
    }
    await this.notifyDecision(
      clientId,
      { ...updated, templateName: ticket.template?.name ?? 'Change Request' },
      'APPROVED',
      cr?.crNumber ?? null,
    );
    return updated;
  }

  /**
   * A held ticket's last approval makes it real work: default open status, SLA
   * clock started, the project manager belled, and — for a customer's ticket —
   * routed exactly as creation would have routed it. Shared by `approve` (the
   * provider's Admin) and `customerApprove` (a company admin, when the template
   * needs no provider approval). The caller tells the raiser.
   */
  private async openHeldTicket(
    ticket: Awaited<ReturnType<TicketsService['findOne']>>,
    clientId: string,
    actorId: string,
    summary: string,
    live: { variant: 'approved' | 'companyApproved'; approverName?: string | null; ackBody?: string; skipRoles?: PersonRole[] },
  ) {
    const id = ticket.id;
    const initial =
      (
        await this.prisma.picklistOption.findFirst({
          where: { clientId, listKey: 'ticketStatus', isActive: true },
          orderBy: { sortOrder: 'asc' },
        })
      )?.value ?? 'Open';
    const now = new Date();
    // The SLA clock starts now: a held ticket was created with its SLA hours but
    // no deadline, so the wait for a decision never counts against it. A
    // deadline someone typed on the form is left as they set it.
    const slaDue = ticket.slaHours && !ticket.dueDate ? new Date(now.getTime() + ticket.slaHours * 3600 * 1000) : null;
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        approvalStatus: 'APPROVED',
        approvedById: actorId,
        approvedAt: now,
        // Now a real, assignable ticket — move it to the default open status.
        ticketStatus: initial,
        statusChangedAt: now,
        ...(slaDue && { dueDate: slaDue, expectedResolutionDate: ticket.expectedResolutionDate ?? slaDue }),
        updatedBy: actorId,
      },
    });
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'APPROVED',
      summary,
    });
    // A customer's ticket is routed now, exactly as it would have been on
    // creation had it not needed approval. A client's ticket raised by staff
    // follows `staffClientRouting` (auto-assign on: routed; off: its raiser).
    const raiser = ticket.createdBy
      ? await this.prisma.user.findUnique({ where: { id: ticket.createdBy }, select: { customerCompanyId: true } })
      : null;
    const unassigned = ticket.technicians.length === 0;
    const staffRule = raiser && !raiser.customerCompanyId && unassigned
      ? await this.staffClientRouting(clientId, ticket, ticket.createdBy, false)
      : null;
    const routes = (!!raiser?.customerCompanyId && unassigned) || !!staffRule?.routes;
    // Live now: routed if it is a client's, then 1. Created and the assignment.
    await this.goLive(clientId, { ...ticket, ...updated }, actorId, { routes, assignTo: staffRule?.assignTo, ...live });
    return updated;
  }

  async reject(
    id: string,
    clientId: string,
    dto: { reason?: string },
    actorId: string,
    viewer: TicketViewer,
  ) {
    const ticket = await this.findOne(id, clientId, viewer);
    if (ticket.approvalStatus !== 'PENDING') {
      throw new BadRequestException('Only tickets awaiting approval can be rejected');
    }
    const reason = dto.reason?.trim();
    if (!reason) {
      throw new BadRequestException('A rejection reason is required');
    }
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        approvalStatus: 'REJECTED',
        rejectionReason: reason,
        rejectedById: actorId,
        rejectedAt: new Date(),
        ticketStatus: 'Rejected',
        statusChangedAt: new Date(),
        updatedBy: actorId,
      },
    });
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'REJECTED',
      summary: 'Ticket request rejected',
      meta: { reason },
    });
    await rejectLinkedChangeRequest(this.prisma, clientId, { id, ticketNumber: ticket.ticketNumber }, actorId, reason);
    await this.notifyDecision(clientId, { ...updated, templateName: ticket.template?.name ?? 'Ticket' }, 'REJECTED');
    return updated;
  }

  /**
   * Tell whoever raised a held ticket how it was decided: a bell for the person
   * who raised it, and an email to them and to the requester named on the
   * ticket when that's someone else (an agent raising a change for a customer).
   * Each address is its own send, so a customer and a provider address never
   * share a `To:`.
   */
  private async notifyDecision(
    clientId: string,
    ticket: {
      id: string; ticketNumber: string; subject: string; templateName: string; createdBy: string | null;
      requestorEmail: string | null; requestorName: string | null; rejectionReason: string | null;
      slaHours: number | null; customerCompanyId: string | null;
    },
    decision: 'APPROVED' | 'REJECTED',
    /** Set for an approved Change Request ticket — the CR it was registered as. */
    crNumber?: string | null,
  ) {
    const approved = decision === 'APPROVED';
    const isChange = crNumber !== undefined;
    const label = `${ticket.ticketNumber} · ${ticket.subject}`;
    try {
      const raiser = ticket.createdBy
        ? await this.prisma.user.findUnique({ where: { id: ticket.createdBy }, select: { id: true, username: true, name: true, email: true } })
        : null;
      if (raiser) {
        await this.notifications.notify({
          clientId, userId: raiser.id, type: approved ? 'TICKET_APPROVED' : 'TICKET_REJECTED', ticketId: ticket.id,
          title: `${ticket.ticketNumber} ${approved ? 'approved' : 'rejected'}`,
          body: approved
            ? isChange
              ? `Your change request was approved${crNumber ? ` and registered as ${crNumber}` : ''}.`
              : `Your ${ticket.templateName} was approved. Its SLA has started.`
            : `Reason: ${ticket.rejectionReason ?? ''}`,
        });
      }

      const company = ticket.customerCompanyId
        ? await this.prisma.customerCompany.findUnique({ where: { id: ticket.customerCompanyId }, select: { name: true } })
        : null;
      // The raiser and, when someone else, the requester — one send each.
      await this.mailEach(
        clientId,
        ticket,
        [
          ...(raiser ? [{ email: raiser.email, name: displayName(raiser) }] : []),
          { email: ticket.requestorEmail, name: ticket.requestorName },
        ],
        {
          event: 'TICKET_APPROVAL_DECIDED', recipient: 'RAISER_AND_REQUESTOR',
          variant: approved ? (isChange ? 'changeApproved' : 'approved') : 'rejected',
          vars: { templateName: ticket.templateName, company: company?.name, crNumber, reason: ticket.rejectionReason },
        },
        `the ${decision.toLowerCase()} notice for ${ticket.ticketNumber}`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to send the ${decision.toLowerCase()} notice for ${ticket.ticketNumber}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  // ---- Stage 1: customer company admin approves/rejects an employee ticket ----

  async customerApprove(id: string, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    if (ticket.approvalStatus !== 'PENDING_CUSTOMER') {
      throw new BadRequestException('Only tickets awaiting your approval can be approved');
    }
    const templateName = ticket.template?.name ?? 'Ticket';
    const approver = await this.prisma.user.findUnique({ where: { id: actorId }, select: { username: true, name: true } });
    const approverName = approver ? displayName(approver) : null;
    // A template that needs the provider's approval goes on to their Admin;
    // any other ticket was held only for this stage and opens now.
    const toProvider = !!ticket.template?.requiresApproval || (!!ticket.template && registersChange(ticket.template));
    let updated;
    if (toProvider) {
      updated = await this.prisma.ticket.update({
        where: { id },
        data: { approvalStatus: 'PENDING', updatedBy: actorId },
      });
      await this.activity.log({
        ticketId: id,
        actorUserId: actorId,
        type: 'CUSTOMER_APPROVED',
        summary: 'Approved by company admin — sent for provider approval',
      });
      // Now it is the provider's call: their Admins hear about it the way they
      // would have had the request been raised straight to them.
      await this.notifyApprovalRequested(clientId, ticket, templateName, ticket.createdBy, approverName);
    } else {
      await this.activity.log({
        ticketId: id,
        actorUserId: actorId,
        type: 'CUSTOMER_APPROVED',
        summary: 'Approved by company admin',
      });
      // Only now is it a ticket the provider has: 1. Created goes out — the
      // "received" bell and email the raiser did not get on raising it.
      updated = await this.openHeldTicket(ticket, clientId, actorId, 'Ticket opened on company admin approval', {
        variant: 'companyApproved',
        approverName,
        ackBody: `${approverName ?? 'Your company admin'} approved it. We've received your ticket ${ticket.ticketNumber} and will get back to you shortly.`,
      });
    }
    // A change request goes on to the provider: the employee learns it has moved on.
    if (toProvider && ticket.createdBy && ticket.createdBy !== actorId) {
      const raiser = await this.prisma.user.findUnique({
        where: { id: ticket.createdBy }, select: { id: true, username: true, name: true, email: true },
      });
      if (raiser) {
        await this.notifications
          .notify({
            clientId, userId: raiser.id, type: 'TICKET_CUSTOMER_APPROVED', ticketId: id,
            title: `${ticket.ticketNumber} sent to your provider`,
            body: `${approverName ?? 'Your company admin'} approved your ${templateName}. It now waits for your provider's approval.`,
          })
          .catch((err) => this.logger.error('Failed to bell the customer approval', err instanceof Error ? err.stack : String(err)));
        await this.mailEach(
          clientId,
          ticket,
          [raiser],
          { event: 'TICKET_SENT_TO_PROVIDER', recipient: 'RAISER', vars: { approverName, templateName } },
          `the customer approval notice for ${ticket.ticketNumber}`,
        );
      }
    }
    return updated;
  }

  async customerReject(
    id: string,
    clientId: string,
    dto: { reason?: string },
    actorId: string,
    viewer: TicketViewer,
  ) {
    const ticket = await this.findOne(id, clientId, viewer);
    if (ticket.approvalStatus !== 'PENDING_CUSTOMER') {
      throw new BadRequestException('Only tickets awaiting your approval can be rejected');
    }
    const reason = dto.reason?.trim();
    if (!reason) {
      throw new BadRequestException('A rejection reason is required');
    }
    const updated = await this.prisma.ticket.update({
      where: { id },
      data: {
        approvalStatus: 'REJECTED',
        rejectionReason: reason,
        rejectedById: actorId,
        rejectedAt: new Date(),
        ticketStatus: 'Rejected',
        statusChangedAt: new Date(),
        updatedBy: actorId,
      },
    });
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'REJECTED',
      summary: 'Ticket rejected by company admin',
      meta: { reason },
    });
    await rejectLinkedChangeRequest(this.prisma, clientId, { id, ticketNumber: ticket.ticketNumber }, actorId, reason);
    if (ticket.createdBy && ticket.createdBy !== actorId) {
      await this.notifications
        .notify({
          clientId, userId: ticket.createdBy, type: 'TICKET_REJECTED', ticketId: id,
          title: `${ticket.ticketNumber} not approved`,
          body: `Your company admin did not approve it. Reason: ${reason}`,
        })
        .catch((err) => this.logger.error('Failed to bell the customer rejection', err instanceof Error ? err.stack : String(err)));
    }
    await this.notifyRejection(updated, clientId);
    return updated;
  }

  /** 8. Ticket Resolved. Who hears of it is the Email Configuration; this says it per audience. */
  private async notifyResolved(ticket: NotifyTicket, clientId: string, actorId: string) {
    const n = ticket.ticketNumber;
    const label = `${n} — ${ticket.subject}`;
    await this.fireEvent(clientId, 'TICKET_RESOLVED', {
      ticket, actorId,

      bell: {
        client: {
          type: 'TICKET_RESOLVED', title: 'Ticket resolved',
          body: `${label} has been resolved. Please review and acknowledge it to close the ticket.`,
        },
        PROJECT_MANAGER: { type: 'PM_TICKET_RESOLVED', title: 'Ticket resolved', body: label },
        staff: { type: 'TICKET_RESOLVED', title: 'Ticket resolved', body: label },
        agent: { type: 'TICKET_RESOLVED', title: 'Ticket resolved', body: label },
      },
    });
  }

  /** Best-effort email to the requestor with the rejection reason. Never throws. */
  private async notifyRejection(
    ticket: { id: string; ticketNumber: string; subject: string; requestorEmail: string | null; requestorName: string | null; rejectionReason: string | null },
    clientId: string,
  ) {
    try {
      if (!ticket.requestorEmail) return;
      await this.mailEach(
        clientId,
        ticket,
        [{ email: ticket.requestorEmail, name: ticket.requestorName }],
        { event: 'TICKET_REJECTED_BY_COMPANY', recipient: 'REQUESTOR', vars: { reason: ticket.rejectionReason } },
        `the rejection email for ${ticket.ticketNumber}`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to send rejection email for ${ticket.ticketNumber}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  async addAttachments(
    id: string,
    clientId: string,
    files: Express.Multer.File[],
    actorId: string,
    viewer: TicketViewer,
  ) {
    try {
      await this.findOne(id, clientId, viewer);
    } catch (e) {
      // Multer wrote the files before the check: a refused upload must not
      // leave them behind on disk.
      await Promise.all((files ?? []).map((f) => unlink(f.path).catch(() => undefined)));
      throw e;
    }
    if (!files?.length) return [];

    await this.prisma.ticketAttachment.createMany({
      data: files.map((file) => ({
        ticketId: id,
        fileName: file.originalname,
        filePath: `/uploads/tickets/${file.filename}`,
        mimeType: file.mimetype,
        size: file.size,
        uploadedBy: actorId,
      })),
    });

    return this.prisma.ticketAttachment.findMany({ where: { ticketId: id } });
  }

  // ---- Worklog / support-hours time tracking --------------------------------

  /**
   * The support-hours pool this ticket's logged time is drawn from, so the Time
   * tab can show what an entry spends. Worklog hours are charged to the customer's
   * pool for the *ticket's product* — that product's own warranty/AMC pool when
   * the customer is on `contractScope = PRODUCT`, the shared customer contract
   * otherwise — by the same `productSupportHours` maths the product screens and
   * the create-ticket form read, so every screen agrees on one figure.
   *
   * `scope: null` means the time lands in no pool at all: either the ticket has no
   * customer, or it carries no product while the customer is on per-product
   * coverage. The UI says so rather than silently showing nothing.
   */
  async ticketSupportHours(id: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    const identity = {
      productId: ticket.productId ?? null,
      productName: (ticket as { productName?: string | null }).productName ?? null,
    };
    const unmapped = { hasPool: false, unlimited: false, allocated: null, used: 0, left: null };
    if (!ticket.customerCompanyId) return { ...identity, ...unmapped, scope: null };
    const pool = await this.customerProducts.productSupportHours(
      clientId,
      ticket.customerCompanyId,
      ticket.productId ?? '',
    );
    return { ...identity, ...pool, scope: (pool as { scope?: string }).scope ?? null };
  }

  async listWorklogs(id: string, clientId: string, viewer: TicketViewer) {
    await this.findOne(id, clientId, viewer);
    return this.prisma.ticketWorklog.findMany({
      where: { ticketId: id },
      orderBy: { workDate: 'desc' },
    });
  }

  /**
   * Create one worklog row and roll its hours into the customer's pool.
   *
   * `addWorklog` — Log time on the Tasks tab — is now the only door in. A task's
   * own hours are an audit of how long it stood in progress and are deliberately
   * never booked here, or the same work would be charged twice.
   *
   * The allowance check is deliberately *not* in here, so a caller with a delta
   * to test rather than a fresh figure can assert its own before writing.
   */
  private async writeWorklog(
    clientId: string,
    ticket: WorklogTicket,
    p: {
      workerId: string; hours: number; workDate: Date; note: string | null;
      taskId?: string | null; taskTitle?: string | null; timeLog?: boolean;
    },
  ) {
    const worker = await this.prisma.user.findUnique({
      where: { id: p.workerId },
      select: { username: true, name: true },
    });
    const worklog = await this.prisma.ticketWorklog.create({
      data: {
        clientId,
        ticketId: ticket.id,
        userId: p.workerId,
        consultantName: worker ? displayName(worker) : null,
        workDate: p.workDate,
        hours: p.hours,
        note: p.note,
        taskId: p.taskId ?? null,
        // Denormalised beside the id: the link is SetNull, so the entry must keep
        // saying what the time was for once the task itself is gone.
        taskTitle: p.taskTitle ?? null,
        timeLog: !!p.timeLog,
        createdBy: p.workerId,
      },
    });

    // A ticket charged by its estimate bills nothing from logged time.
    if (ticket.chargeByEstimate) return worklog;
    // A MONTHLY pool tracks usage in its ledger; no-op for FULL_AMC / unlimited.
    await this.customerProducts.adjustLoggedHours(
      clientId, ticket.customerCompanyId, ticket.productId ?? null, p.hours, worklog.workDate,
    );
    // Rolling the new hours into the pool may trip the "hours low" alert. Routed
    // through the customer's own coverage scope so the threshold is measured on
    // the pool that actually governs this ticket, not a company-wide total.
    await this.customerProducts.alertOnLoggedHours(
      clientId,
      ticket.customerCompanyId,
      ticket.productId ?? null,
    );
    return worklog;
  }

  /**
   * Delete one worklog row and reverse the ledger draw-down for the month the work
   * was logged in. Returns false when the row is already gone — the task timer
   * tolerates that (the entry may have been removed from the time list), while
   * `deleteWorklog` turns it into a 404.
   */
  private async dropWorklog(clientId: string, ticket: WorklogTicket, worklogId: string) {
    const wl = await this.prisma.ticketWorklog.findFirst({
      where: { id: worklogId, ticketId: ticket.id },
    });
    if (!wl) return false;
    await this.prisma.ticketWorklog.delete({ where: { id: worklogId } });
    if (ticket.chargeByEstimate) return true; // its hours were never charged
    await this.customerProducts.adjustLoggedHours(
      clientId, ticket.customerCompanyId, ticket.productId ?? null, -Number(wl.hours), wl.workDate,
    );
    return true;
  }

  async addWorklog(id: string, dto: CreateWorklogDto, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    // Resolution-tab time is the functional side's; task hours (booked on a
    // task's completion) stay open to the technical team.
    if (!dto.taskId) {
      await this.assertMayResolve(ticket, clientId, viewer);
      if (!(await isTickedTechLead(this.prisma, clientId, ticket, viewer.id))) await this.assertNotTechTeam(ticket, clientId, viewer);
    }
    const hours = Number(dto.hours);
    // On a ticket charged by its estimate, the Resolution entry's hours are
    // optional (client request) — the entry may carry notes alone.
    const hoursOptional = ticket.chargeByEstimate && !dto.taskId;
    if (hoursOptional ? !(hours >= 0) : !(hours > 0)) throw new BadRequestException('Hours must be greater than zero');

    // The linked task is optional, but it has to be one of this ticket's — scoped
    // to the ticket so an id from another one can't be attached to these hours.
    const task = dto.taskId
      ? await this.prisma.ticketTask.findFirst({
          where: { id: dto.taskId, ticketId: id },
          select: { id: true, title: true },
        })
      : null;
    if (dto.taskId && !task) throw new NotFoundException('Task not found on this ticket');

    // The Resolution tab holds one entry (notes + hours) per resolution round:
    // a reopen starts a new round, the earlier entries stay as history. Task
    // hours are booked against their tasks and are not limited.
    if (!task) {
      await this.assertTicketOpen(ticket, clientId, 'logging time');
      const existing = await this.prisma.ticketWorklog.count({
        where: { ticketId: id, taskId: null, timeLog: false, ...this.currentRound(ticket) },
      });
      if (existing > 0) {
        throw new BadRequestException('This ticket already has a resolution entry — delete it to log again');
      }
    }

    // Refuse hours that would break the customer's support-hours allowance before
    // anything is written (unless the pool allows excess). Throws on a violation.
    // A ticket charged by its estimate was checked when the estimate was set.
    if (!ticket.chargeByEstimate) {
      await this.customerProducts.assertHoursWithinAllowance(
        clientId, ticket.customerCompanyId, ticket.productId ?? null, hours,
      );
    }

    return this.writeWorklog(clientId, ticket, {
      workerId: actorId,
      hours,
      workDate: dto.workDate ? new Date(dto.workDate) : new Date(),
      note: dto.note?.trim() || null,
      taskId: task?.id ?? null,
      taskTitle: task?.title ?? null,
    });
  }

  /**
   * The Log time card (client request): on a ticket charged by its estimate,
   * the time actually spent is logged as often as needed — a record beside the
   * estimate, never charged to the client's support hours (`writeWorklog` skips
   * the pool for these tickets). Each entry is a History line. Up to
   * `TIME_LOG_DAILY_MAX` hours a day per person on this ticket, counted over
   * this card's entries, the day read on the organization's time zone.
   * Entries are not edited or deleted.
   */
  async logTime(id: string, dto: LogTimeDto, clientId: string, actorId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    if (!ticket.chargeByEstimate || ticket.estimatedHours == null) {
      throw new BadRequestException('Set the estimated hours first — time is logged once the estimate is saved');
    }
    await this.assertMayResolve(ticket, clientId, viewer);
    if (!(await isTickedTechLead(this.prisma, clientId, ticket, viewer.id))) await this.assertNotTechTeam(ticket, clientId, viewer);
    await this.assertTicketOpen(ticket, clientId, 'logging time');
    const hours = Number(dto.hours);
    if (!(hours > 0)) throw new BadRequestException('Hours must be greater than zero');
    const note = dto.note?.trim();
    if (!note) throw new BadRequestException('Say what the time was spent on');

    const tz = (await this.prisma.client.findUnique({ where: { id: clientId }, select: { timeZone: true } }))?.timeZone || 'Asia/Kolkata';
    const dayOf = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    const now = new Date();
    const today = dayOf(now);
    const recent = await this.prisma.ticketWorklog.findMany({
      where: { ticketId: id, userId: actorId, timeLog: true, workDate: { gte: new Date(now.getTime() - 36 * 3600_000) } },
      select: { hours: true, workDate: true },
    });
    const already = recent.filter((w) => dayOf(w.workDate) === today).reduce((sum, w) => sum + Number(w.hours), 0);
    if (already + hours > TIME_LOG_DAILY_MAX + 1e-9) {
      const left = Math.max(0, TIME_LOG_DAILY_MAX - already);
      throw new BadRequestException(
        `At most ${TIME_LOG_DAILY_MAX} hours a day per person on this ticket — you have logged ${+already.toFixed(2)} today`
        + (left > 0 ? `, so ${+left.toFixed(2)} more can be logged` : ''),
      );
    }

    const worklog = await this.writeWorklog(clientId, ticket, {
      workerId: actorId, hours, workDate: now, note, timeLog: true,
    });
    await this.activity.log({
      ticketId: id,
      actorUserId: actorId,
      type: 'TIME_LOGGED',
      summary: `Time logged: ${+hours.toFixed(2)} ${hours === 1 ? 'hr' : 'hrs'} — ${note}`,
      meta: { worklogId: worklog.id, hours },
    });
    return worklog;
  }

  /**
   * Drop every hour booked against one task, reversing each from the support-hours
   * ledger, and report what was removed. Called when the task itself is deleted:
   * the hours go with the work they were logged against, and the customer's pool
   * is credited back.
   *
   * Deliberately not `onDelete: Cascade` on the FK — the database would delete the
   * rows without ever telling the ledger, silently leaving a `MONTHLY` pool
   * showing hours it no longer holds any entry for. The link stays `SetNull` so
   * any other path that removes a task keeps the entries (and their denormalised
   * `taskTitle`) rather than losing them unreversed; this method is the one door
   * that means "these hours were logged in error too".
   */
  async dropWorklogsForTask(ticketId: string, taskId: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(ticketId, clientId, viewer);
    const logs = await this.prisma.ticketWorklog.findMany({
      where: { ticketId, taskId },
      select: { id: true, hours: true },
    });
    let hours = 0;
    for (const wl of logs) {
      // Through `dropWorklog`, so the ledger reversal can never drift from the
      // one the time list's own delete performs.
      if (await this.dropWorklog(clientId, ticket, wl.id)) hours += Number(wl.hours);
    }
    return { count: logs.length, hours };
  }

  /**
   * Correct a Resolution-tab entry (notes and/or hours) — allowed in every state
   * but Closed, Resolved included, so a typo can still be fixed before the client
   * signs off. Hours move the customer's pool by the difference alone: an
   * increase passes the allowance gate first, and a MONTHLY ledger is adjusted
   * by the delta. Editing the current round's entry on a resolved ticket keeps
   * `Ticket.resolution` — the text the client acknowledges — in step with it.
   */
  async updateWorklog(
    id: string, worklogId: string, dto: UpdateWorklogDto, clientId: string, actorId: string, viewer: TicketViewer,
  ) {
    const ticket = await this.findOne(id, clientId, viewer);
    await this.assertMayResolve(ticket, clientId, viewer);
    if (!(await isTickedTechLead(this.prisma, clientId, ticket, viewer.id))) await this.assertNotTechTeam(ticket, clientId, viewer);
    if (['closed', ...FINAL_STATUS_LABELS].includes(await this.statusLabel(clientId, ticket.ticketStatus))) {
      throw new BadRequestException('This ticket is finished — its entries can no longer be edited');
    }
    const wl = await this.prisma.ticketWorklog.findFirst({ where: { id: worklogId, ticketId: id } });
    if (!wl) throw new NotFoundException('Worklog not found');
    // Task hours are corrected on their task, not here.
    if (wl.taskId) throw new BadRequestException('Time booked on a task is edited on that task');
    if (wl.timeLog) throw new BadRequestException('A Log time entry is a record and cannot be edited');

    const note = dto.note !== undefined ? dto.note.trim() : (wl.note ?? '');
    if (!note) throw new BadRequestException('Resolution notes cannot be empty');
    const hours = dto.hours !== undefined ? Number(dto.hours) : Number(wl.hours);
    if (ticket.chargeByEstimate ? !(hours >= 0) : !(hours > 0)) throw new BadRequestException('Hours must be greater than zero');
    const delta = hours - Number(wl.hours);
    // Only a ticket charged by its logged time moves the pool when an entry changes.
    const charged = !ticket.chargeByEstimate;

    if (charged && delta > 0) {
      await this.customerProducts.assertHoursWithinAllowance(
        clientId, ticket.customerCompanyId, ticket.productId ?? null, delta,
      );
    }
    const updated = await this.prisma.ticketWorklog.update({
      where: { id: worklogId },
      data: { note, hours },
    });
    if (charged && delta !== 0) {
      await this.customerProducts.adjustLoggedHours(
        clientId, ticket.customerCompanyId, ticket.productId ?? null, delta, wl.workDate,
      );
      if (delta > 0) {
        await this.customerProducts.alertOnLoggedHours(clientId, ticket.customerCompanyId, ticket.productId ?? null);
      }
    }
    const currentRound = !ticket.reopenedAt || wl.createdAt > ticket.reopenedAt;
    if (ticket.resolvedAt && currentRound && note !== (ticket.resolution ?? '')) {
      await this.prisma.ticket.update({ where: { id }, data: { resolution: note, updatedBy: actorId } });
    }
    const changes = [
      ...(delta !== 0 ? [`hours ${Number(wl.hours)} → ${hours}`] : []),
      ...(note !== (wl.note ?? '') ? ['notes'] : []),
    ];
    if (changes.length) {
      await this.activity.log({
        ticketId: id,
        actorUserId: actorId,
        type: 'WORKLOG_UPDATED',
        summary: `Resolution entry edited: ${changes.join(', ')}`,
      });
    }
    return updated;
  }

  /** Worklogs written since the last reopen — the round now being resolved. */
  private currentRound(ticket: { reopenedAt: Date | null }): Prisma.TicketWorklogWhereInput {
    return ticket.reopenedAt ? { createdAt: { gt: ticket.reopenedAt } } : {};
  }

  async deleteWorklog(id: string, worklogId: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.findOne(id, clientId, viewer);
    // A resolution entry is a record once its round is resolved: locked while the
    // ticket is resolved, and an earlier round's entry stays locked after a reopen
    // — deleting it would hand worked hours back to the client's pool.
    const wl = await this.prisma.ticketWorklog.findFirst({
      where: { id: worklogId, ticketId: id },
      select: { taskId: true, createdAt: true, timeLog: true },
    });
    if (wl?.timeLog) throw new BadRequestException('A Log time entry is a record and cannot be deleted');
    if (wl && !wl.taskId) {
      if (ticket.resolvedAt) {
        throw new BadRequestException('This ticket is resolved — its resolution entry can no longer be deleted');
      }
      if (ticket.reopenedAt && wl.createdAt <= ticket.reopenedAt) {
        throw new BadRequestException('This entry belongs to an earlier resolution and can no longer be deleted');
      }
    }
    if (!(await this.dropWorklog(clientId, ticket, worklogId))) {
      throw new NotFoundException('Worklog not found');
    }
    return { message: 'Worklog removed' };
  }

}
