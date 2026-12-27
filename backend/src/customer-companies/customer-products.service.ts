import { EmailTemplatesService } from '../email-templates/email-templates.service';
import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { isS4Hana, DEPLOYMENT_MODELS } from './deployment-model';
import { CLIENT_PRODUCT_COLUMNS, CLIENT_PRODUCT_IMPORT_NOTES } from './client-product-sheet';
import {
  CONSULTANT_COLUMNS, CONSULTANT_IMPORT_NOTES, DEFAULT_CONSULTANTS_PRODUCT, NO_MODULE_CELLS, PRIMARY_MARK,
} from './client-sheet';
import { clientMatcher } from '../lib/import-lookups';
import { importTemplate, readSheet, rowReader, asText, errorText, type ImportResult } from '../lib/spreadsheet';
import { staffMatcher } from '../lib/staff-lookup';
import { CustomerCompanyProduct, CustomerCompany, Prisma } from '@prisma/client';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from '../mail/mailer.service';
import { NotificationsService } from '../notifications/notifications.service';
import { portalLink, renderLetter } from '../lib/letter-email';
import {
  AssignProductDto, UpdateProductTermsDto, RenewAmcDto, CreateProductRequestDto, GrantRequestDto, SetContractDto,
  RenewContractDto, AddCustomerConsultantDto, SetClientServicesDto,
} from './dto/customer-product.dto';
import { productOffForClient } from './module-switch';
import { assertAssignableManager, managerName, MANAGER_SELECT } from './client-managers';
import { isServicesOnly, CLIENT_TYPE_LABELS, type ClientType } from './client-type';
import { type AgentPicker, type IssueType } from '../tickets/auto-assign';
import { techAssistanceEnabled } from '../tickets/tech-assistance';

const DAY = 86_400_000;
/**
 * How many days before coverage ends the client is warned. Measured in days
 * left, not percent elapsed — a 30-day heads-up is the same promise on a
 * one-year AMC and on a three-month one.
 */
const EXPIRY_REMINDER_DAYS = [90, 60, 30];
/** A lapsed shared contract gets its "has ended" notice only if it ended this recently. */
const ENDED_NOTICE_WINDOW_DAYS = 30;
/**
 * The reminder due now, or null: the tightest window the contract has reached
 * (45 days left → the 60-day one), provided it is tighter than the last one sent.
 * One reminder per sweep at most — a contract that first appears inside 30 days
 * gets the 30-day reminder alone, not all three at once.
 */
const reminderDue = (left: number, lastSent: number | null) => {
  const reached = EXPIRY_REMINDER_DAYS.filter((d) => left <= d);
  if (!reached.length) return null;
  const due = Math.min(...reached);
  return lastSent == null || due < lastSent ? due : null;
};
const daysLeft = (end: Date) => Math.ceil((end.getTime() - Date.now()) / DAY);
const monthsAfter = (d: Date, months: number) => {
  const r = new Date(d);
  r.setMonth(r.getMonth() + months);
  return r;
};
// Rough whole-month span between two dates, for the display "months" fields.
const monthsBetween = (start: Date, end: Date) =>
  Math.max(1, Math.round((end.getTime() - start.getTime()) / (30.44 * DAY)));

/** One `TicketWorklog` entry, reduced to what the pool maths needs. */
type LoggedHour = { hours: number; at: Date };

/**
 * What "no contract yet" looks like on each side, used when a scope switch resets
 * the contract being entered. These are the models' own defaults — the state a
 * client has before anyone has agreed terms — so "empty" means the same thing
 * here as it does for a brand-new client or a freshly assigned product.
 *
 * Both cover exactly the terms, the purchase order and its invoice, and the
 * support-hours settings. Nothing else: consultants, covered products, and the
 * hours and visits already used are all outside the reset.
 */
const BLANK_CONTRACT = {
  contractCoverageType: 'AMC',
  contractStart: null,
  contractEnd: null,
  contractHours: null,
  contractHoursUnlimited: false,
  contractVisits: null,
  contractMonthlyCost: null,
  contractPoNumber: null,
  contractPoFileUrl: null,
  contractPoFileName: null,
  contractHoursPeriod: 'FULL_AMC',
  contractCarryForward: false,
  contractAllowExcess: false,
  contractExcessRate: null,
  contractToleranceHours: null,
  contractAllowTicketsAfterHours: true,
  contractThirdPartyIntegration: false,
  contractPlanRollout: false,
  contractCrApplicable: false,
  contractCrMaxPerMonth: null,
  contractCrMaxHours: null,
  contractExpiryAlertSentAt: null,
  contractExpiryReminderDays: null,
} satisfies Prisma.CustomerCompanyUpdateInput;

const BLANK_PRODUCT_TERMS = {
  purchaseDate: null,
  warrantyMonths: 12,
  warrantyEnd: null,
  freeAmcMonths: 12,
  amcType: 'FREE',
  amcStart: null,
  amcEnd: null,
  amcMonthlyCost: null,
  freeAmcHours: null,
  freeAmcHoursUnlimited: true,
  freeAmcVisits: null,
  paidAmcMonths: null,
  paidAmcHours: null,
  paidAmcHoursUnlimited: false,
  paidAmcVisits: null,
  poNumber: null,
  poFileUrl: null,
  poFileName: null,
  amcHoursPeriod: 'FULL_AMC',
  amcCarryForward: false,
  amcAllowExcess: false,
  amcExcessRate: null,
  amcToleranceHours: null,
  amcAllowTicketsAfterHours: true,
  amcThirdPartyIntegration: false,
  amcPlanRollout: false,
  amcCrApplicable: false,
  amcCrMaxPerMonth: null,
  amcCrMaxHours: null,
  expiryAlertSentAt: null,
  expiryReminderDays: null,
  hoursAlertSentAt: null,
  warrantyAlertSentAt: null,
} satisfies Prisma.CustomerCompanyProductUncheckedUpdateManyInput;

/** The contract's services block — the same shape for a shared contract and a product. */
const servicesView = (s: {
  thirdPartyIntegration: boolean; planRollout: boolean;
  crApplicable: boolean; crMaxPerMonth: number | null; crMaxHours: Prisma.Decimal | null;
}) => ({
  thirdPartyIntegration: s.thirdPartyIntegration,
  planRollout: s.planRollout,
  crApplicable: s.crApplicable,
  crMaxPerMonth: s.crApplicable ? s.crMaxPerMonth : null,
  crMaxHours: s.crApplicable && s.crMaxHours != null ? Number(s.crMaxHours) : null,
});

@Injectable()
export class CustomerProductsService {
  constructor(
    private prisma: PrismaService,
    private mailer: MailerService,
    private notifications: NotificationsService,
    private emailTemplates: EmailTemplatesService,
  ) {}

  // ---- coverage maths --------------------------------------------------------

  /** Reject invalid / inverted coverage windows before they hit the DB. */
  private assertRange(start: Date, end: Date) {
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()))
      throw new BadRequestException('Invalid start or end date');
    if (end.getTime() <= start.getTime())
      throw new BadRequestException('End date must be after the start date');
  }

  /**
   * Resolve a Unlimited / Limited support-hours choice into what the DB stores.
   * Unlimited is the explicit "no cap" state — the allocation is cleared so no
   * pool maths, deduction or "running low" alert ever applies to it. Limited must
   * carry a real allocation, so a missing or zero figure is rejected.
   */
  private resolveHoursPool(
    unlimitedFlag: boolean | undefined,
    hours: number | undefined,
    currentUnlimited: boolean,
    currentHours: number | null,
  ): { unlimited: boolean; hours: number | null } {
    const unlimited = unlimitedFlag ?? currentUnlimited;
    if (unlimited) return { unlimited: true, hours: null };
    const value = hours ?? currentHours;
    if (value == null || value <= 0)
      throw new BadRequestException('Support hours must be greater than zero, or set to unlimited');
    return { unlimited: false, hours: value };
  }

  private pctElapsed(start?: Date | null, end?: Date | null): number {
    if (!start || !end) return 0;
    const total = end.getTime() - start.getTime();
    if (total <= 0) return 100;
    return Math.max(0, Math.min(100, Math.round(((Date.now() - start.getTime()) / total) * 100)));
  }
  private daysLeft(end?: Date | null): number | null {
    if (!end) return null;
    return Math.ceil((end.getTime() - Date.now()) / DAY);
  }
  /** A human "X mo Y d" countdown to a date. */
  private timeLeft(end?: Date | null): { days: number | null; label: string } {
    if (!end) return { days: null, label: '—' };
    const days = Math.ceil((end.getTime() - Date.now()) / DAY);
    if (days <= 0) return { days, label: 'Ended' };
    const months = Math.floor(days / 30);
    const rem = days % 30;
    return { days, label: months > 0 ? `${months} mo ${rem} d` : `${days} d` };
  }

  // ---- monthly support-hours ledger + excess config -------------------------

  /** "YYYY-MM" for the month a date falls in. */
  private periodLabel(at: Date = new Date()) {
    return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`;
  }
  /** Midnight on the first of a date's calendar month. */
  private monthStart(at: Date = new Date()) {
    return new Date(at.getFullYear(), at.getMonth(), 1);
  }

  /**
   * Site visits used **this calendar month** from one pool. The visit allowance
   * (`freeAmcVisits` / `paidAmcVisits` / `contractVisits`) is per month, so this
   * is counted on read from the visits themselves — every VISITED row whose
   * draw-down landed on this pool (`contractDeducted` + `deductedCpId`, the same
   * markers `client-visits` writes), bucketed by its `visitDate`. It resets on
   * the 1st with no sweep, and a visit back-dated into last month counts there.
   * The stored `visitsUsed` / `contractVisitsUsed` counters are lifetime totals
   * and are deliberately not what any screen quotes.
   */
  private visitsThisMonth(pool: { cpId: string } | { companyId: string }) {
    const from = this.monthStart();
    const to = new Date(from.getFullYear(), from.getMonth() + 1, 1);
    return this.prisma.clientVisit.count({
      where: {
        contractDeducted: true,
        visitDate: { gte: from, lt: to },
        ...('cpId' in pool
          ? { deductedCpId: pool.cpId }
          : { customerCompanyId: pool.companyId, deductedCpId: null }),
      },
    });
  }

  /**
   * The support-hours pool that actually governs a (company, product): the shared
   * customer contract when the customer is on CUSTOMER scope, otherwise the named
   * product's active (paid/free) pool. `hours` is read per the pool's period —
   * a per-month allowance under MONTHLY, a whole-term one under FULL_AMC. Returns
   * null when nothing governs (unknown company/product). Carries the excess switch.
   */
  private async resolvePoolConfig(clientId: string, companyId: string, productId: string | null) {
    const company = await this.prisma.customerCompany.findFirst({ where: { id: companyId, clientId } });
    if (!company) return null;
    // An Implementation client has no pool at all: nothing caps, ledgers or
    // blocks its hours, which is what every caller of this resolver relies on.
    if (isServicesOnly(company)) return null;
    if (company.contractScope === 'CUSTOMER') {
      return {
        scope: 'CONTRACT' as const, ownerId: company.id, clientId,
        period: company.contractHoursPeriod, unlimited: company.contractHoursUnlimited, hours: company.contractHours,
        carryForward: company.contractCarryForward, allowExcess: company.contractAllowExcess,
        toleranceHours: Number(company.contractToleranceHours ?? 0),
        allowTicketsAfterHours: company.contractAllowTicketsAfterHours,
      };
    }
    if (!productId) return null;
    const cp = await this.prisma.customerCompanyProduct.findFirst({ where: { customerCompanyId: companyId, productId } });
    if (!cp) return null;
    const paid = cp.amcType === 'PAID';
    return {
      scope: 'PRODUCT' as const, ownerId: cp.id, clientId,
      period: cp.amcHoursPeriod, unlimited: paid ? cp.paidAmcHoursUnlimited : cp.freeAmcHoursUnlimited,
      hours: paid ? cp.paidAmcHours : cp.freeAmcHours,
      carryForward: cp.amcCarryForward, allowExcess: cp.amcAllowExcess,
      toleranceHours: Number(cp.amcToleranceHours ?? 0),
      allowTicketsAfterHours: cp.amcAllowTicketsAfterHours,
    };
  }

  /**
   * The ledger row for a pool's month, created on first touch. `carriedIn` is the
   * previous month's unused balance when carry-forward is on, else zero — so the
   * row is a self-contained snapshot the sweep and the views can both read.
   */
  private async ledgerRowFor(
    scope: 'CONTRACT' | 'PRODUCT', ownerId: string, clientId: string,
    allocated: number, carryForward: boolean, at: Date = new Date(),
  ) {
    const periodLabel = this.periodLabel(at);
    const found = await this.prisma.supportHoursLedger.findUnique({
      where: { scope_ownerId_periodLabel: { scope, ownerId, periodLabel } },
    });
    if (found) return found;
    let carriedIn = 0;
    if (carryForward) {
      const prevLabel = this.periodLabel(new Date(at.getFullYear(), at.getMonth() - 1, 1));
      const prev = await this.prisma.supportHoursLedger.findUnique({
        where: { scope_ownerId_periodLabel: { scope, ownerId, periodLabel: prevLabel } },
      });
      if (prev) carriedIn = Math.max(0, prev.allocated + prev.carriedIn - Number(prev.used));
    }
    return this.prisma.supportHoursLedger.create({
      data: { clientId, scope, ownerId, periodStart: this.monthStart(at), periodLabel, allocated, carriedIn },
    });
  }

  /** Current-month allocated / carried-in / used / available for a MONTHLY pool. */
  private async monthlyAvailability(p: {
    scope: 'CONTRACT' | 'PRODUCT'; ownerId: string; clientId: string; hours: number; carryForward: boolean;
  }) {
    const row = await this.ledgerRowFor(p.scope, p.ownerId, p.clientId, p.hours, p.carryForward);
    const used = Number(row.used);
    return { allocated: row.allocated, carriedIn: row.carriedIn, used, available: row.allocated + row.carriedIn - used };
  }

  /** Keep the current month's allocation in step with an edited MONTHLY figure. */
  private async refreshLedgerAllocation(
    scope: 'CONTRACT' | 'PRODUCT', ownerId: string, clientId: string, allocated: number, carryForward: boolean,
  ) {
    const row = await this.ledgerRowFor(scope, ownerId, clientId, allocated, carryForward);
    if (row.allocated !== allocated) {
      await this.prisma.supportHoursLedger.update({ where: { id: row.id }, data: { allocated } });
    }
  }

  /** A renewal starts a clean month: allocation reset, nothing carried or used. */
  private async resetLedgerForRenewal(
    scope: 'CONTRACT' | 'PRODUCT', ownerId: string, clientId: string, allocated: number,
  ) {
    const periodLabel = this.periodLabel();
    await this.prisma.supportHoursLedger.upsert({
      where: { scope_ownerId_periodLabel: { scope, ownerId, periodLabel } },
      update: { allocated, carriedIn: 0, used: 0 },
      create: { clientId, scope, ownerId, periodStart: this.monthStart(), periodLabel, allocated, carriedIn: 0 },
    });
  }

  /** Build the `support` view block (config + MONTHLY availability) shared by both scopes. */
  private async buildSupportView(cfg: {
    scope: 'CONTRACT' | 'PRODUCT'; ownerId: string; clientId: string;
    period: string; unlimited: boolean; hours: number | null;
    carryForward: boolean; allowExcess: boolean; excessRate: Prisma.Decimal | null;
    toleranceHours: Prisma.Decimal | null;
    allowTicketsAfterHours: boolean;
  }, hideMoney = false) {
    const base = {
      period: cfg.period, carryForward: cfg.carryForward,
      allowExcess: cfg.allowExcess,
      // What an excess hour is charged at — money, so withheld from non-Admins.
      excessRate: hideMoney || cfg.excessRate == null ? null : Number(cfg.excessRate),
      // Hours loggable past the allowance before the excess rule applies.
      toleranceHours: cfg.toleranceHours == null ? null : Number(cfg.toleranceHours),
      allowTicketsAfterHours: cfg.allowTicketsAfterHours,
    };
    if (cfg.period !== 'MONTHLY' || cfg.unlimited || cfg.hours == null) {
      return { ...base, currentAllocated: null, carriedIn: 0, currentUsed: 0, available: null };
    }
    const m = await this.monthlyAvailability({ ...cfg, hours: cfg.hours });
    return { ...base, currentAllocated: m.allocated, carriedIn: m.carriedIn, currentUsed: m.used, available: m.available };
  }

  /**
   * Enforce the support-hours allowance before time is logged. Within the pool →
   * allowed. Over it → refused unless the pool allows excess, in which case the
   * hours are logged as they are (charged at the pool's excess rate). Unlimited
   * or unmapped pools are never capped. Public so the ticket-worklog path can call it.
   */
  async assertHoursWithinAllowance(
    clientId: string, companyId: string | null | undefined, productId: string | null | undefined, addHours: number,
  ) {
    if (!companyId || !(addHours > 0)) return;
    const cfg = await this.resolvePoolConfig(clientId, companyId, productId ?? null);
    if (!cfg) return;
    const pool = await this.productSupportHours(clientId, companyId, productId ?? '');
    if (!pool.hasPool || pool.allocated == null) return; // unlimited / unmapped — no cap
    // Within the allowance plus its tolerance: the excess rule doesn't apply yet.
    if (pool.used + addHours <= pool.allocated + cfg.toleranceHours) return;
    if (!cfg.allowExcess) {
      throw new BadRequestException('Support-hours allowance exhausted — enable excess hours to log more time.');
    }
  }

  /**
   * Gate a customer raising a new ticket on their support-hours pool. Refused
   * only when the pool is genuinely spent AND the tenant has turned
   * `allowTicketsAfterHours` off for whichever pool governs (the shared contract,
   * or the named product's own coverage). Unlimited and unmapped pools never
   * block, and neither does a pool with hours left. Staff-raised tickets don't
   * come through here — the setting is about the client's own self-service door.
   */
  async assertMayRaiseTicket(
    clientId: string, companyId: string | null | undefined, productId: string | null | undefined,
  ) {
    if (!companyId) return;
    const cfg = await this.resolvePoolConfig(clientId, companyId, productId ?? null);
    if (!cfg || cfg.allowTicketsAfterHours) return;
    const pool = await this.productSupportHours(clientId, companyId, productId ?? '');
    if (!pool.hasPool || pool.allocated == null) return; // unlimited / unmapped — no cap
    if (pool.used < pool.allocated) return;              // hours still left
    throw new BadRequestException(
      'Your support-hours allowance is exhausted — new tickets are not accepted until it is renewed. Please contact your support provider.',
    );
  }

  /**
   * Move a MONTHLY pool's ledger by `delta` hours for the month of `at` (positive
   * on a new worklog, negative on delete). No-op for FULL_AMC / unlimited pools,
   * whose usage the on-read aggregation already tracks. Public for the worklog path.
   */
  async adjustLoggedHours(
    clientId: string, companyId: string | null | undefined, productId: string | null | undefined,
    deltaHours: number, at: Date,
  ) {
    if (!companyId || !deltaHours) return;
    const cfg = await this.resolvePoolConfig(clientId, companyId, productId ?? null);
    if (!cfg || cfg.period !== 'MONTHLY' || cfg.unlimited || cfg.hours == null) return;
    const row = await this.ledgerRowFor(cfg.scope, cfg.ownerId, cfg.clientId, cfg.hours, cfg.carryForward, at);
    await this.prisma.supportHoursLedger.update({ where: { id: row.id }, data: { used: { increment: deltaHours } } });
  }

  /** Customer-facing view: warranty + AMC countdowns, live hours/visits left, agents. */
  private async toView(
    cp: CustomerCompanyProduct & {
      product?: { name: string; code: string; modules?: { id: string }[] } | null;
      productManager?: { name: string | null; username: string } | null;
    },
    clientId: string,
    agents: string[] = [],
    ticketHours = 0,
    // Consultants read these screens too (read-only). What a client pays — the
    // contract amount and the excess-hours rate — is not theirs to see, so the
    // figures are withheld here rather than only hidden in the UI.
    hideMoney = false,
  ) {
    const now = Date.now();
    const paid = cp.amcType === 'PAID';
    // Active pool = paid allocation once subscribed, else the free-period allocation.
    // Unlimited coverage has no allocation at all — nothing to spend down.
    const hoursUnlimited = paid ? cp.paidAmcHoursUnlimited : cp.freeAmcHoursUnlimited;
    const allocHours = hoursUnlimited ? null : paid ? cp.paidAmcHours : cp.freeAmcHours;
    const allocVisits = paid ? cp.paidAmcVisits : cp.freeAmcVisits;
    // Two things consume the pool: usage logged straight against the pool
    // (`hoursUsed`) and time consultants log on the customer's tickets for this
    // product. Both are shown together as one "hours spent" figure. Client visits
    // deliberately draw down only the visit count, never these hours.
    const loggedHours = Number(cp.hoursUsed);
    const hoursUsed = loggedHours + ticketHours;
    const visitsUsedNow = allocVisits == null ? 0 : await this.visitsThisMonth({ cpId: cp.id });
    const warranty = this.timeLeft(cp.warrantyEnd);
    const amc = this.timeLeft(cp.amcEnd);
    return {
      id: cp.id,
      productId: cp.productId,
      productName: cp.product?.name ?? null,
      productCode: cp.product?.code ?? null,
      status: cp.status,
      purchaseDate: cp.purchaseDate,
      agents,
      warranty: {
        months: cp.warrantyMonths,
        end: cp.warrantyEnd,
        daysLeft: warranty.days,
        label: warranty.label,
        pct: this.pctElapsed(cp.purchaseDate, cp.warrantyEnd),
        active: cp.warrantyEnd ? cp.warrantyEnd.getTime() > now : false,
      },
      amc: {
        type: cp.amcType,
        start: cp.amcStart,
        end: cp.amcEnd,
        daysLeft: amc.days,
        label: amc.label,
        pct: this.pctElapsed(cp.amcStart, cp.amcEnd),
        active: cp.amcEnd ? cp.amcEnd.getTime() > now : false,
        freeMonths: cp.freeAmcMonths,
      },
      // Live support-hours + visits for the current period.
      hours: {
        unlimited: hoursUnlimited,
        allocated: allocHours,
        used: hoursUsed,
        left: allocHours == null ? null : Math.max(0, allocHours - hoursUsed),
        fromLogged: loggedHours,
        fromTickets: ticketHours,
      },
      // Per month: `used` is this month's visits (see visitsThisMonth).
      visits: {
        allocated: allocVisits,
        used: visitsUsedNow,
        left: allocVisits == null ? null : Math.max(0, allocVisits - visitsUsedNow),
      },
      // This product's own purchase order, used when the client is on PRODUCT
      // scope. On CUSTOMER scope one PO covers everything and the screens read
      // the contract's fields instead.
      poNumber: cp.poNumber,
      poFileUrl: cp.poFileUrl,
      poFileName: cp.poFileName,
      inactiveModuleIds: cp.inactiveModuleIds,
      switchedOff: cp.switchedOff,
      techCategories: cp.techCategories,
      // The product switched off, or every module switched off, for this client
      // makes the product inactive for them — see module-switch.ts.
      activeForClient: !productOffForClient((cp.product?.modules ?? []).map((m) => m.id), cp.inactiveModuleIds, cp.switchedOff),
      productManagerId: cp.productManagerId,
      deploymentModel: cp.deploymentModel,
      trQaApproval: cp.trQaApproval,
      trPrdApproval: cp.trPrdApproval,
      productManagerName: managerName(cp.productManager),
      // Paid-AMC terms shown so the customer knows what a subscription buys.
      paidTerms: {
        months: cp.paidAmcMonths,
        monthlyCost: hideMoney || cp.amcMonthlyCost == null ? null : Number(cp.amcMonthlyCost),
        hoursUnlimited: cp.paidAmcHoursUnlimited,
        hours: cp.paidAmcHoursUnlimited ? null : cp.paidAmcHours,
        visits: cp.paidAmcVisits,
      },
      // Period / carry-forward / excess config + (MONTHLY) this month's availability.
      support: await this.buildSupportView({
        scope: 'PRODUCT', ownerId: cp.id, clientId,
        period: cp.amcHoursPeriod, unlimited: hoursUnlimited, hours: allocHours,
        carryForward: cp.amcCarryForward, allowExcess: cp.amcAllowExcess, excessRate: cp.amcExcessRate,
        toleranceHours: cp.amcToleranceHours,
        allowTicketsAfterHours: cp.amcAllowTicketsAfterHours,
      }, hideMoney),
      services: servicesView({
        thirdPartyIntegration: cp.amcThirdPartyIntegration, planRollout: cp.amcPlanRollout,
        crApplicable: cp.amcCrApplicable, crMaxPerMonth: cp.amcCrMaxPerMonth, crMaxHours: cp.amcCrMaxHours,
      }),
    };
  }

  // ---- support hours logged on tickets ---------------------------------------

  /**
   * Time consultants logged on a customer's tickets, bucketed by the ticket's
   * product. Support hours are consumed two ways — a client visit draws the pool
   * down at write time, and `TicketWorklog` rows accumulate against the ticket —
   * so the pools the customer sees must add the ticket side in.
   *
   * Deliberately an on-read aggregate rather than a stored counter: deleting a
   * worklog corrects itself, and hours already logged count with no back-fill.
   */
  private async ticketHours(companyId: string, clientId: string) {
    // A ticket raised since estimates exist charges its estimated hours, once set,
    // dated when it was set — its logged time is a record only. Older tickets
    // (`chargeByEstimate` false) keep charging what was logged on them.
    const [logged, estimated] = await Promise.all([
      this.prisma.ticketWorklog.findMany({
        where: { clientId, ticket: { customerCompanyId: companyId, chargeByEstimate: false } },
        select: { hours: true, workDate: true, ticket: { select: { productId: true } } },
      }),
      this.prisma.ticket.findMany({
        where: { clientId, customerCompanyId: companyId, chargeByEstimate: true, estimatedHours: { not: null } },
        select: { estimatedHours: true, estimatedAt: true, createdAt: true, productId: true },
      }),
    ]);
    const rows = [
      ...logged.map((r) => ({ hours: Number(r.hours), at: r.workDate, productId: r.ticket.productId })),
      ...estimated.map((t) => ({ hours: Number(t.estimatedHours), at: t.estimatedAt ?? t.createdAt, productId: t.productId })),
    ];
    const byProduct = new Map<string, LoggedHour[]>();
    const all: LoggedHour[] = [];
    for (const r of rows) {
      const entry: LoggedHour = { hours: r.hours, at: r.at };
      all.push(entry);
      const pid = r.productId;
      if (!pid) continue;   // unrouted ticket — counts only against a shared contract
      const list = byProduct.get(pid);
      if (list) list.push(entry);
      else byProduct.set(pid, [entry]);
    }
    return { byProduct, all };
  }

  /**
   * Sum logged hours from a coverage window's start onward. Renewing zeroes the
   * stored counters, so the ticket side has to reset with them — otherwise last
   * period's time would keep eating the new pool. Nothing caps the far end: time
   * logged after coverage lapsed is still spent against the latest pool.
   */
  private hoursSince(entries: LoggedHour[] | undefined, start?: Date | null) {
    if (!entries?.length) return 0;
    const from = start ? start.getTime() : -Infinity;
    return entries.reduce((sum, e) => (e.at.getTime() >= from ? sum + e.hours : sum), 0);
  }

  /** Map of productId -> assigned agent usernames for a company (product-scoped + default). */
  private async agentsByProduct(companyId: string, clientId: string) {
    const rows = await this.prisma.customerConsultant.findMany({ where: { clientId, customerCompanyId: companyId } });
    if (!rows.length) return { byProduct: new Map<string, string[]>(), defaults: [] as string[] };
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, username: true } });
    const nameById = new Map(users.map((u) => [u.id, u.username]));
    // Dedupe per product — an agent assigned to several modules/tracks of the same
    // product should appear once.
    const byProductSet = new Map<string, Set<string>>();
    const defaultSet = new Set<string>();
    for (const r of rows) {
      if (!r.isPrimary) continue; // cards show only the primary consultant of each cell
      const name = nameById.get(r.userId);
      if (!name) continue;
      if (r.productId) {
        if (!byProductSet.has(r.productId)) byProductSet.set(r.productId, new Set());
        byProductSet.get(r.productId)!.add(name);
      } else defaultSet.add(name);
    }
    const byProduct = new Map<string, string[]>([...byProductSet].map(([k, v]) => [k, [...v]]));
    return { byProduct, defaults: [...defaultSet] };
  }

  private async ownedCompany(companyId: string, clientId: string) {
    const c = await this.prisma.customerCompany.findFirst({ where: { id: companyId, clientId } });
    if (!c) throw new NotFoundException('Customer company not found');
    return c;
  }

  /**
   * A customer is on exactly ONE coverage scope, so a write that belongs to the
   * other one must be refused rather than silently landing in a pool nothing
   * reads. The UI already hides these controls; this closes the API behind them.
   */
  private assertScope(company: { contractScope: string; clientType?: string }, expected: 'PRODUCT' | 'CUSTOMER') {
    this.assertAmc(company);
    if (company.contractScope === expected) return;
    throw new BadRequestException(
      expected === 'PRODUCT'
        ? 'This customer is on one shared customer contract — edit the contract instead of per-product coverage.'
        : 'This customer is on per-product coverage — edit the product’s terms instead of a customer contract.',
    );
  }

  /**
   * An Implementation client has no AMC: no contract, terms, pool, PO or renewal.
   * Every AMC write funnels through here (directly or via `assertScope`) so the
   * API refuses what the screens never offer.
   */
  private assertAmc(company: { clientType?: string }) {
    if (!isServicesOnly(company)) return;
    const label = CLIENT_TYPE_LABELS[company.clientType as ClientType] ?? company.clientType ?? '';
    const article = /^[aeiou]/i.test(label) ? 'an' : 'a';
    throw new BadRequestException(
      `This is ${article} ${label} client — it has no AMC terms. Change its client type to AMC to add a support contract.`,
    );
  }

  /** `ownedCp`, refused for an Implementation client — for AMC paperwork that is scope-agnostic (the PO). */
  private async assertCpAmc(cpId: string, clientId: string) {
    const cp = await this.prisma.customerCompanyProduct.findFirst({
      where: { id: cpId, customerCompany: { clientId } },
      include: { customerCompany: { select: { clientType: true } } },
    });
    if (!cp) throw new NotFoundException('Customer product not found');
    this.assertAmc(cp.customerCompany);
    return cp;
  }

  /** `ownedCp` plus the owning company, for scope-guarded per-product writes. */
  private async ownedCpInScope(cpId: string, clientId: string) {
    const cp = await this.prisma.customerCompanyProduct.findFirst({
      where: { id: cpId, customerCompany: { clientId } },
      include: { product: true, customerCompany: { select: { contractScope: true, clientType: true } } },
    });
    if (!cp) throw new NotFoundException('Customer product not found');
    this.assertScope(cp.customerCompany, 'PRODUCT');
    return cp;
  }

  // ---- provider: assign / edit / renew / remove ------------------------------

  async assignProduct(companyId: string, dto: AssignProductDto, clientId: string, actorId?: string) {
    const company = await this.ownedCompany(companyId, clientId);
    const product = await this.prisma.product.findFirst({ where: { id: dto.productId, clientId } });
    if (!product) throw new NotFoundException('Product not found');
    // S/4HANA needs its deployment model at assignment (client request) — it
    // picks the product line's technical lead. That lead is used only while
    // Technical Assistance is off (on, each category has its own lead), so the
    // model is required only then and optional while it is on. Only new
    // assignments are held to this; client products saved before keep whatever they have.
    const deploymentModel = isS4Hana(product.name) ? dto.deploymentModel ?? null : null;
    if (isS4Hana(product.name) && !deploymentModel && !(await techAssistanceEnabled(this.prisma, clientId))) {
      throw new BadRequestException(`Pick the deployment model for ${product.name}`);
    }
    const deployment = deploymentModel ? { deploymentModel } : {};

    // Under a shared contract the contract owns the one timeline, so assigning
    // only records that it covers the product — the same row `setContract`'s
    // `productIds` writes. Per-product terms here would be a pool nothing reads.
    // An Implementation client has no timeline at all, so it records the same.
    if (company.contractScope === 'CUSTOMER' || isServicesOnly(company)) {
      return this.prisma.customerCompanyProduct.upsert({
        where: { customerCompanyId_productId: { customerCompanyId: companyId, productId: dto.productId } },
        update: { status: 'ACTIVE', ...deployment },
        create: { customerCompanyId: companyId, productId: dto.productId, status: 'ACTIVE', ...deployment },
      });
    }

    // Coverage is ONE timeline: Warranty (free) OR AMC (paid), chosen by coverageType.
    // The DB keeps free* = warranty pool, paid* = AMC pool; amcType FREE = under
    // warranty, PAID = under AMC. Support-hours/visits go to the active phase's pool.
    const paid = dto.coverageType === 'AMC';
    const start = dto.startDate ? new Date(dto.startDate) : new Date();
    const end = dto.endDate ? new Date(dto.endDate) : monthsAfter(start, 12);
    this.assertRange(start, end);
    const months = monthsBetween(start, end);
    // Warranty is free support, so it starts Unlimited unless the caller says
    // otherwise; a paid AMC keeps the existing "type a figure" default.
    const pool = this.resolveHoursPool(dto.supportHoursUnlimited, dto.supportHours, !paid, null);
    const data = {
      status: 'ACTIVE',
      purchaseDate: start,
      warrantyMonths: months,
      warrantyEnd: end,
      freeAmcMonths: months,
      amcType: paid ? 'PAID' : 'FREE',
      amcStart: start,
      amcEnd: end,
      paidAmcMonths: months,
      amcMonthlyCost: paid ? dto.contractAmount ?? null : null,
      // Only the active phase's pool is set on assign; the other stays empty until
      // the coverage is switched.
      freeAmcHours: paid ? null : pool.hours,
      freeAmcHoursUnlimited: paid ? true : pool.unlimited,
      freeAmcVisits: paid ? null : dto.visits ?? null,
      paidAmcHours: paid ? pool.hours : null,
      paidAmcHoursUnlimited: paid ? pool.unlimited : false,
      paidAmcVisits: paid ? dto.visits ?? null : null,
      hoursUsed: 0,
      visitsUsed: 0,
      expiryAlertSentAt: null,
      expiryReminderDays: null,
      hoursAlertSentAt: null,
      warrantyAlertSentAt: null,
      // Support-hours config (defaults keep today's whole-term, no-excess behaviour).
      amcHoursPeriod: dto.hoursPeriod ?? 'FULL_AMC',
      amcCarryForward: dto.carryForward ?? false,
      amcAllowExcess: dto.allowExcess ?? false,
      amcExcessRate: dto.excessRate ?? null,
      amcToleranceHours: dto.toleranceHours ?? null,
      amcAllowTicketsAfterHours: dto.allowTicketsAfterHours ?? true,
      amcThirdPartyIntegration: dto.thirdPartyIntegration ?? false,
      amcPlanRollout: dto.planRollout ?? false,
      amcCrApplicable: dto.crApplicable ?? false,
      amcCrMaxPerMonth: dto.crApplicable ? dto.crMaxPerMonth ?? null : null,
      amcCrMaxHours: dto.crApplicable ? dto.crMaxHours ?? null : null,
      ...deployment,
    };
    const cp = await this.prisma.customerCompanyProduct.upsert({
      where: { customerCompanyId_productId: { customerCompanyId: companyId, productId: dto.productId } },
      update: data,
      create: { customerCompanyId: companyId, productId: dto.productId, ...data },
    });
    // Seed a clean current-month ledger row for a MONTHLY pool.
    const isPaid = cp.amcType === 'PAID';
    const effUnlimited = isPaid ? cp.paidAmcHoursUnlimited : cp.freeAmcHoursUnlimited;
    const effHours = isPaid ? cp.paidAmcHours : cp.freeAmcHours;
    if (cp.amcHoursPeriod === 'MONTHLY' && !effUnlimited && effHours != null) {
      await this.resetLedgerForRenewal('PRODUCT', cp.id, clientId, effHours);
    }
    return cp;
  }


  // ---- Clients screen: import client products and client consultants -------

  /** The Client products sheet, blank, with an Instructions tab. */
  productImportTemplate() {
    return importTemplate('Client products', CLIENT_PRODUCT_COLUMNS, CLIENT_PRODUCT_IMPORT_NOTES);
  }

  /** The Client consultants sheet, blank — the export's Consultants columns. */
  consultantImportTemplate() {
    return importTemplate('Consultants', CONSULTANT_COLUMNS, CONSULTANT_IMPORT_NOTES);
  }

  /**
   * One lookup per import for the two things every row names: the client (by
   * company code, else exact name — a shared name is refused) and the product
   * (by name or code). Both refuse rather than guess.
   */
  private async importLookups(clientId: string) {
    const matchClient = await clientMatcher(this.prisma, clientId);
    const companies = await this.prisma.customerCompany.findMany({ where: { clientId }, select: { id: true, status: true } });
    const status = new Map(companies.map((c) => [c.id, c.status]));
    const products = await this.prisma.product.findMany({
      where: { clientId },
      select: { id: true, name: true, code: true, consultantMode: true, techCategories: true },
    });
    const byKey = new Map<string, typeof products>();
    for (const p of products) {
      for (const key of new Set([p.name, p.code].map((k) => k?.trim().toLowerCase()).filter(Boolean) as string[])) {
        byKey.set(key, [...(byKey.get(key) ?? []), p]);
      }
    }
    return {
      /** The row's client, refused when it is inactive. */
      client: (text: string) => {
        if (!text) throw new BadRequestException('Client is required');
        const c = matchClient(text);
        if (status.get(c.id) !== 'ACTIVE') throw new BadRequestException(`Client "${c.name}" is inactive — make it active first`);
        return c;
      },
      product: (text: string) => {
        if (!text) throw new BadRequestException('Product is required');
        const hits = byKey.get(text.trim().toLowerCase()) ?? [];
        if (!hits.length) throw new BadRequestException(`Product "${text}" is not on the Products screen`);
        if (hits.length > 1) throw new BadRequestException(`More than one product matches "${text}" — use its code`);
        return hits[0];
      },
    };
  }

  /**
   * Assigns products to clients from one sheet, one row per client × product
   * (client request; it replaced the per-client import). A new product goes
   * through `assignProduct` with no terms — the defaults the Assign a product
   * page saves when nothing is typed — takes the product's technical assistance
   * categories, and switches the client's auto-assignment on. One the client
   * already has keeps its terms (re-assigning would reset them and the hours
   * used): only its deployment model and project manager are updated. Rows run
   * serially, and each answers in the per-row account. Nothing is emailed.
   */
  async importProductsSheet(clientId: string, actorId: string, file?: Express.Multer.File): Promise<ImportResult> {
    const records = readSheet(file);
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };
    const col = (h: string) => CLIENT_PRODUCT_COLUMNS.find((c) => c.header === h)!;
    const find = await this.importLookups(clientId);
    const matchStaff = await staffMatcher(this.prisma, clientId);
    const MODEL_LABELS: Record<string, string> = { PRIVATE_CLOUD: 'Private Cloud', PUBLIC_CLOUD: 'Public Cloud', ON_PREMISES: 'On-Premises', ECC: 'ECC' };

    for (const [i, record] of records.entries()) {
      const line = i + 2;
      try {
        if (!Object.values(record).some((v) => asText(v))) continue;
        const read = rowReader(record);
        const cell = (h: string) => asText(read(col(h)));

        const company = find.client(cell('Client'));
        const product = find.product(cell('Product'));
        const deploymentModel = importDeploymentModel(read(col('Deployment model')), MODEL_LABELS);

        let managerId: string | undefined;
        let note: string | null = null;
        const managerText = cell('Project manager');
        if (managerText) {
          const m = matchStaff(managerText);
          if (m.id) managerId = m.id;
          else note = `Project manager "${managerText}" left blank — ${m.problem}. The rest of the row was saved.`;
        }

        const existing = await this.prisma.customerCompanyProduct.findUnique({
          where: { customerCompanyId_productId: { customerCompanyId: company.id, productId: product.id } },
          select: { id: true },
        });
        if (existing) {
          if (deploymentModel && isS4Hana(product.name)) await this.setDeploymentModel(existing.id, deploymentModel, clientId);
          if (managerId) await this.setProductManager(existing.id, managerId, clientId);
          result.updated += 1;
        } else {
          const cp = await this.assignProduct(company.id, { productId: product.id, deploymentModel }, clientId, actorId);
          // The Assign page starts the categories empty; an imported product
          // takes the product's own, so its tickets can ask for technical help
          // (its consultants fall back to the product's until the client gets its own).
          await this.prisma.customerCompanyProduct.update({
            where: { id: cp.id }, data: { techCategories: product.techCategories },
          });
          await this.prisma.customerCompany.update({ where: { id: company.id }, data: { autoAssignTickets: true } });
          if (managerId) await this.setProductManager(cp.id, managerId, clientId);
          result.created += 1;
        }
        if (note) result.errors.push({ row: line, message: note });
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: line, message: errorText(e) });
      }
    }
    return result;
  }

  /**
   * Sets clients' consultants from one sheet, one row per client × product ×
   * module (client request) — the export's Consultants sheet, read by name so
   * the whole export can be posted back. Each filled track cell replaces that
   * cell's list with the names given, in order, the first (or the one marked
   * "(primary)") primary; a blank cell is left alone. Any active staff member
   * may be named; on a product row, one the Products screen doesn't list there
   * yet is added to that product's same module / track too (client request).
   * Names that can't be used are skipped and listed; a cell none of
   * whose names can be used is left as it was. The product's consultant mode
   * and the client's module switches are held to, as on the client screen.
   */
  async importConsultantsSheet(clientId: string, file?: Express.Multer.File): Promise<ImportResult> {
    const records = readSheet(file, 'Consultants');
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [], notes: [] };
    const col = (h: string) => CONSULTANT_COLUMNS.find((c) => c.header === h)!;
    const find = await this.importLookups(clientId);
    const matchStaff = await staffMatcher(this.prisma, clientId);
    const TRACKS = [
      { header: 'Technical', track: 'TECHNICAL' },
      { header: 'Functional', track: 'FUNCTIONAL' },
      { header: 'Others', track: null },
    ] as const;

    // Per product: its modules (with their tracks, for the Products screen top-up below).
    const productInfo = new Map<string, Promise<{ modules: { id: string; name: string; tracks: string[] }[] }>>();
    const infoFor = (productId: string) => {
      if (!productInfo.has(productId)) {
        productInfo.set(productId, (async () => ({
          modules: await this.prisma.productModule.findMany({ where: { productId }, select: { id: true, name: true, tracks: true } }),
        }))());
      }
      return productInfo.get(productId)!;
    };

    for (const [i, record] of records.entries()) {
      const line = i + 2;
      try {
        if (!Object.values(record).some((v) => asText(v))) continue;
        const read = rowReader(record);
        const cell = (h: string) => asText(read(col(h)));
        // A row naming no consultants sets nothing (a blank cell leaves its list
        // alone) — e.g. the export's row carrying only technical assistance.
        if (!cell('Technical') && !cell('Functional') && !cell('Others')) continue;

        const company = find.client(cell('Client'));
        const productText = cell('Product');
        const moduleText = cell('Module');
        const noModule = !moduleText || NO_MODULE_CELLS.includes(moduleText.trim().toLowerCase());
        const isDefault = productText.trim().toLowerCase() === DEFAULT_CONSULTANTS_PRODUCT.toLowerCase();

        let productId: string | null = null;
        let moduleId: string | null = null;
        let productName = '';
        let moduleName = '';
        if (isDefault) {
          if (!noModule) throw new BadRequestException('The default consultants row takes no module');
        } else {
          const product = find.product(productText);
          const cp = await this.prisma.customerCompanyProduct.findUnique({
            where: { customerCompanyId_productId: { customerCompanyId: company.id, productId: product.id } },
            select: { inactiveModuleIds: true },
          });
          if (!cp) throw new BadRequestException(`${company.name} does not have ${product.name} — assign the product first`);
          const info = await infoFor(product.id);
          if (product.consultantMode === 'MODULES') {
            if (noModule) throw new BadRequestException(`${product.name} assigns consultants per module — fill the Module`);
            const want = moduleText.trim().toLowerCase();
            const mod = info.modules.filter((m) => m.name.trim().toLowerCase() === want);
            if (!mod.length) throw new BadRequestException(`Module "${moduleText}" is not a module of ${product.name}`);
            if (mod.length > 1) throw new BadRequestException(`${product.name} has more than one module named "${moduleText}"`);
            if (cp.inactiveModuleIds.includes(mod[0].id)) {
              throw new BadRequestException(`${mod[0].name} is switched off for ${company.name} — switch it on on the client's product screen first`);
            }
            moduleId = mod[0].id;
            moduleName = mod[0].name;
          } else if (!noModule) {
            throw new BadRequestException(`${product.name} assigns consultants to the whole product — leave the Module blank`);
          }
          productId = product.id;
          productName = product.name;
        }

        const notes: string[] = [];
        let changed = false;
        for (const t of TRACKS) {
          const text = cell(t.header);
          if (!text) continue;
          const names = text.split(',').map((n) => n.trim()).filter(Boolean);
          const ids: string[] = [];
          let primary: string | null = null;
          for (const raw of names) {
            const marked = PRIMARY_MARK.test(raw);
            const name = raw.replace(PRIMARY_MARK, '').trim();
            const m = matchStaff(name);
            if (!m.id) { notes.push(`${t.header}: "${name}" skipped — ${m.problem}`); continue; }
            if (!ids.includes(m.id)) ids.push(m.id);
            if (marked && !primary) primary = m.id;
          }
          if (!ids.length) {
            notes.push(`${t.header}: no name could be used, so that list was left as it was`);
            continue;
          }
          const ordered = primary ? [primary, ...ids.filter((id) => id !== primary)] : ids;
          // The cell, exactly as the client screen's grid addresses it. Others
          // is every track that is neither Technical nor Functional (stored null).
          const where: Prisma.CustomerConsultantWhereInput = {
            clientId, customerCompanyId: company.id, productId, moduleId,
            ...(t.track ? { track: t.track } : { OR: [{ track: null }, { track: { notIn: ['TECHNICAL', 'FUNCTIONAL'] } }] }),
          };
          // A product row also tops up the Products screen (client request —
          // consultants there are otherwise added one by one): whoever the cell
          // names that the product's same module / track lacks is appended,
          // after the people already there, so its primary and order stay.
          const topUp: Prisma.PrismaPromise<unknown>[] = [];
          const added: string[] = [];
          if (productId) {
            const productTrack = t.track ?? 'OTHERS';
            const trackWhere = t.track ?? { notIn: ['TECHNICAL', 'FUNCTIONAL'] };
            const there = moduleId
              ? await this.prisma.moduleConsultant.findMany({ where: { moduleId, track: trackWhere }, select: { userId: true } })
              : await this.prisma.productConsultant.findMany({ where: { productId, track: trackWhere }, select: { userId: true } });
            const have = new Set(there.map((c) => c.userId));
            const missing = ordered.filter((id) => !have.has(id));
            if (missing.length) {
              const at = (userId: string, n: number) => ({
                track: productTrack, userId, isPrimary: there.length === 0 && n === 0, sortOrder: there.length + n,
              });
              if (moduleId) {
                topUp.push(this.prisma.moduleConsultant.createMany({ data: missing.map((u, n) => ({ moduleId: moduleId!, ...at(u, n) })) }));
                const mod = (await infoFor(productId)).modules.find((m) => m.id === moduleId)!;
                if (!mod.tracks.includes(productTrack)) {
                  topUp.push(this.prisma.productModule.update({ where: { id: moduleId }, data: { tracks: { push: productTrack } } }));
                  mod.tracks.push(productTrack);
                }
              } else {
                topUp.push(this.prisma.productConsultant.createMany({ data: missing.map((u, n) => ({ productId: productId!, ...at(u, n) })) }));
                const product = await this.prisma.product.findUnique({ where: { id: productId }, select: { tracks: true } });
                if (product && !product.tracks.includes(productTrack)) {
                  topUp.push(this.prisma.product.update({ where: { id: productId }, data: { tracks: { push: productTrack } } }));
                }
              }
              added.push(...missing);
            }
          }

          // Routing reads primary first, then the order added: stamp that order.
          const base = Date.now();
          await this.prisma.$transaction([
            ...topUp,
            this.prisma.customerConsultant.deleteMany({ where }),
            ...ordered.map((userId, n) => this.prisma.customerConsultant.create({
              data: {
                clientId, customerCompanyId: company.id, productId, moduleId, track: t.track,
                userId, isPrimary: n === 0, createdAt: new Date(base + n),
              },
            })),
          ]);
          changed = true;
          if (added.length) {
            const people = await this.prisma.user.findMany({ where: { id: { in: added } }, select: { id: true, name: true, username: true } });
            const label = new Map(people.map((u) => [u.id, u.name || u.username]));
            const place = [productName, moduleName, t.header].filter(Boolean).join(' · ');
            result.notes!.push({ row: line, message: `${added.map((id) => label.get(id)).join(', ')} added to ${place} on the Products screen` });
          }
        }
        if (changed) result.updated += 1;
        else result.skipped += 1;
        for (const message of notes) result.errors.push({ row: line, message });
        if (!changed && !notes.length) result.errors.push({ row: line, message: 'No consultants named — nothing changed' });
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: line, message: errorText(e) });
      }
    }
    return result;
  }

  private async ownedCp(cpId: string, clientId: string) {
    const cp = await this.prisma.customerCompanyProduct.findFirst({
      where: { id: cpId, customerCompany: { clientId } },
      include: { product: true },
    });
    if (!cp) throw new NotFoundException('Customer product not found');
    return cp;
  }

  async updateTerms(cpId: string, dto: UpdateProductTermsDto, clientId: string, actorId?: string) {
    const cp = await this.ownedCpInScope(cpId, clientId);
    const wasType = cp.amcType === 'PAID' ? 'AMC' : 'WARRANTY';
    const coverageType = dto.coverageType ?? wasType;
    const paid = coverageType === 'AMC';
    const switched = coverageType !== wasType;   // switching phase → fresh pool
    // One coverage window; only the active phase's pool is written (the other is
    // preserved so switching back keeps its terms).
    const start = dto.startDate ? new Date(dto.startDate)
      : (paid ? cp.amcStart : cp.purchaseDate) ?? new Date();
    const end = dto.endDate ? new Date(dto.endDate)
      : (paid ? cp.amcEnd : cp.warrantyEnd) ?? monthsAfter(start, 12);
    this.assertRange(start, end);
    const months = monthsBetween(start, end);
    // Only touch the hours pool when the caller actually sent a choice, so a
    // partial edit (e.g. dates only) leaves the saved Unlimited/Limited state be.
    const wantsPool = dto.supportHoursUnlimited !== undefined || dto.supportHours !== undefined;
    const pool = wantsPool
      ? this.resolveHoursPool(
          dto.supportHoursUnlimited,
          dto.supportHours,
          paid ? cp.paidAmcHoursUnlimited : cp.freeAmcHoursUnlimited,
          paid ? cp.paidAmcHours : cp.freeAmcHours,
        )
      : null;
    const updated = await this.prisma.customerCompanyProduct.update({
      where: { id: cpId },
      data: {
        purchaseDate: start,
        warrantyMonths: months,
        warrantyEnd: end,
        freeAmcMonths: months,
        paidAmcMonths: months,
        amcType: paid ? 'PAID' : 'FREE',
        amcStart: start,
        amcEnd: end,
        status: 'ACTIVE',
        // A new end date is a new deadline to remind about; re-saving other terms
        // keeps the reminders already sent, so none goes out twice.
        ...(end.getTime() !== cp.amcEnd?.getTime() ? { expiryAlertSentAt: null, expiryReminderDays: null } : {}),
        hoursAlertSentAt: null,
        ...(switched ? { hoursUsed: 0, visitsUsed: 0 } : {}),
        // Support-hours config (absent=keep, explicit-null clears the rate).
        ...(dto.hoursPeriod !== undefined ? { amcHoursPeriod: dto.hoursPeriod } : {}),
        ...(dto.carryForward !== undefined ? { amcCarryForward: dto.carryForward } : {}),
        ...(dto.allowExcess !== undefined ? { amcAllowExcess: dto.allowExcess } : {}),
        ...(dto.excessRate !== undefined ? { amcExcessRate: dto.excessRate } : {}),
        ...(dto.toleranceHours !== undefined ? { amcToleranceHours: dto.toleranceHours } : {}),
        ...(dto.allowTicketsAfterHours !== undefined ? { amcAllowTicketsAfterHours: dto.allowTicketsAfterHours } : {}),
        ...(dto.thirdPartyIntegration !== undefined ? { amcThirdPartyIntegration: dto.thirdPartyIntegration } : {}),
        ...(dto.planRollout !== undefined ? { amcPlanRollout: dto.planRollout } : {}),
        ...(dto.crApplicable !== undefined ? { amcCrApplicable: dto.crApplicable } : {}),
        ...(dto.crMaxPerMonth !== undefined ? { amcCrMaxPerMonth: dto.crMaxPerMonth } : {}),
        ...(dto.crMaxHours !== undefined ? { amcCrMaxHours: dto.crMaxHours } : {}),
        // CR switched off → its limits go too, whatever the caller sent.
        ...(dto.crApplicable === false ? { amcCrMaxPerMonth: null, amcCrMaxHours: null } : {}),
        ...(paid
          ? {
              ...(dto.contractAmount !== undefined ? { amcMonthlyCost: dto.contractAmount } : {}),
              ...(pool ? { paidAmcHours: pool.hours, paidAmcHoursUnlimited: pool.unlimited } : {}),
              ...(dto.visits !== undefined ? { paidAmcVisits: dto.visits } : {}),
            }
          : {
              ...(pool ? { freeAmcHours: pool.hours, freeAmcHoursUnlimited: pool.unlimited } : {}),
              ...(dto.visits !== undefined ? { freeAmcVisits: dto.visits } : {}),
            }),
      },
    });
    // Keep the current month's ledger allocation in step with a MONTHLY figure.
    const isPaid = updated.amcType === 'PAID';
    const effUnlimited = isPaid ? updated.paidAmcHoursUnlimited : updated.freeAmcHoursUnlimited;
    const effHours = isPaid ? updated.paidAmcHours : updated.freeAmcHours;
    if (updated.amcHoursPeriod === 'MONTHLY' && !effUnlimited && effHours != null) {
      await this.refreshLedgerAllocation('PRODUCT', updated.id, clientId, effHours, updated.amcCarryForward);
    }
    return updated;
  }

  /**
   * Fire "support hours running low" against whichever pool actually governs this
   * customer — their shared contract, or the named product's own pool. One entry
   * point so the worklog, the manual usage log and the visit log can never alert
   * off different numbers, and each pool alerts at most once per period.
   *
   * Uses `productSupportHours`, so the threshold is measured against the SAME
   * figure the ticket form and the product screens display (stored counter plus
   * ticket worklogs), not a stored counter alone.
   */
  private async alertIfHoursLow(clientId: string, companyId: string, productId: string | null) {
    const pool = await this.productSupportHours(clientId, companyId, productId ?? '');
    if (!pool.hasPool || pool.allocated == null) return;      // unlimited or unmapped
    if (pool.used < pool.allocated * 0.85) return;

    if (pool.scope === 'CUSTOMER') {
      const c = await this.prisma.customerCompany.findUnique({
        where: { id: companyId },
        select: { contractAlertSentAt: true },
      });
      if (c?.contractAlertSentAt) return;
      await this.prisma.customerCompany.update({
        where: { id: companyId },
        data: { contractAlertSentAt: new Date() },
      });
      await this.notifyCompanyAdmins(companyId, clientId, {
        type: 'CONTRACT', title: 'Support hours running low',
        body: `You've used ${pool.used} of ${pool.allocated} contracted support hours.`,
      });
      return;
    }

    const cp = await this.prisma.customerCompanyProduct.findFirst({
      where: { customerCompanyId: companyId, productId: productId ?? '' },
      select: { id: true, hoursAlertSentAt: true, product: { select: { name: true } } },
    });
    if (!cp || cp.hoursAlertSentAt) return;
    await this.prisma.customerCompanyProduct.update({
      where: { id: cp.id },
      data: { hoursAlertSentAt: new Date() },
    });
    await this.notifyCompanyAdmins(companyId, clientId, {
      type: 'PRODUCT_AMC', title: 'Support hours running low',
      body: `You've used ${pool.used} of ${pool.allocated} support hours for ${cp.product?.name ?? 'your product'}.`,
    });
  }

  /**
   * Public entry point for the ticket worklog path: time logged on a ticket
   * consumes the pool for that ticket's product under the customer's own scope.
   */
  async alertOnLoggedHours(clientId: string, companyId: string | null | undefined, productId: string | null | undefined) {
    if (!companyId) return;
    await this.alertIfHoursLow(clientId, companyId, productId ?? null);
  }

  /** Log support-hours / a site visit used against the current AMC period. */
  async logUsage(cpId: string, dto: { hours?: number; visits?: number }, clientId: string) {
    const cp = await this.ownedCpInScope(cpId, clientId);
    await this.assertHoursWithinAllowance(clientId, cp.customerCompanyId, cp.productId, dto.hours ?? 0);
    const updated = await this.prisma.customerCompanyProduct.update({
      where: { id: cpId },
      data: {
        hoursUsed: { increment: dto.hours ?? 0 },
        visitsUsed: { increment: dto.visits ?? 0 },
      },
      include: { product: true },
    });
    // MONTHLY pools track usage in the ledger; no-op otherwise.
    await this.adjustLoggedHours(clientId, updated.customerCompanyId, updated.productId, dto.hours ?? 0, new Date());
    await this.alertIfHoursLow(clientId, updated.customerCompanyId, updated.productId);
    return updated;
  }

  /** Renew into a paid AMC period from today; reactivates a terminated product. */
  async renewAmc(cpId: string, dto: RenewAmcDto, clientId: string) {
    const cp = await this.ownedCpInScope(cpId, clientId);
    const start = new Date();
    const months = dto.months ?? cp.paidAmcMonths ?? 12;
    const pool = this.resolveHoursPool(dto.amcHoursUnlimited, dto.amcHoursPerMonth, cp.paidAmcHoursUnlimited, cp.paidAmcHours);
    const updated = await this.prisma.customerCompanyProduct.update({
      where: { id: cpId },
      data: {
        status: 'ACTIVE',
        amcType: 'PAID',
        amcStart: start,
        amcEnd: monthsAfter(start, months),
        paidAmcMonths: months,
        amcMonthlyCost: dto.amcMonthlyCost ?? cp.amcMonthlyCost,
        paidAmcHours: pool.hours,
        paidAmcHoursUnlimited: pool.unlimited,
        paidAmcVisits: dto.amcVisitsPerMonth ?? cp.paidAmcVisits,
        // New paid period → fresh pools.
        hoursUsed: 0,
        visitsUsed: 0,
        expiryAlertSentAt: null,
        expiryReminderDays: null,
        hoursAlertSentAt: null,
        warrantyAlertSentAt: cp.warrantyAlertSentAt,
      },
      include: { product: true },
    });
    // A new paid period starts a clean month for a MONTHLY pool.
    if (updated.amcHoursPeriod === 'MONTHLY' && !updated.paidAmcHoursUnlimited && updated.paidAmcHours != null) {
      await this.resetLedgerForRenewal('PRODUCT', updated.id, clientId, updated.paidAmcHours);
    }
    await this.notifyCompanyAdmins(cp.customerCompanyId, clientId, {
      type: 'PRODUCT_AMC', title: 'AMC renewed',
      body: `Your AMC for ${updated.product?.name ?? 'a product'} is active until ${updated.amcEnd?.toDateString()}.`,
    });
    return updated;
  }

  /**
   * Switch one of the product's modules on or off for this client alone. Off
   * means the client's new tickets can't name it; their consultants for it, and
   * tickets already raised against it, are untouched. Either contract scope —
   * the consultant grid it sits on serves both.
   */
  async setModuleActive(cpId: string, moduleId: string, isActive: boolean, clientId: string) {
    let cp = await this.ownedCp(cpId, clientId);
    // Under the product switch every module reads off; the choices kept beneath
    // it come back when the product is switched on, and are changed after that.
    if (cp.switchedOff) throw new BadRequestException('The product is switched off for this client — switch it on first');
    const mod = await this.prisma.productModule.findFirst({ where: { id: moduleId, productId: cp.productId } });
    if (!mod) throw new NotFoundException('Module not found on this product');
    // Compare-and-set: the write lands only if the list is still what was read,
    // so two switches clicked in quick succession can't overwrite each other.
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = cp.inactiveModuleIds;
      const rest = current.filter((id) => id !== moduleId);
      const inactiveModuleIds = isActive ? rest : [...rest, moduleId];
      if (inactiveModuleIds.length === current.length && inactiveModuleIds.every((id, i) => id === current[i])) {
        return { inactiveModuleIds };
      }
      const { count } = await this.prisma.customerCompanyProduct.updateMany({
        where: { id: cpId, inactiveModuleIds: { equals: current } },
        data: { inactiveModuleIds },
      });
      if (count) return { inactiveModuleIds };
      cp = await this.ownedCp(cpId, clientId);
    }
    throw new ConflictException('The module switches changed while saving — please try again.');
  }

  /**
   * Switch the whole product on or off for this client (client request) — the
   * switch beside its name on the client product screen, for a product with
   * modules or without. Off: no new tickets or CRs on it, every module reads
   * off, but `inactiveModuleIds` is left as it was, so switching back on
   * restores exactly the modules that were on. If those were every module (so
   * the product would stay inactive), switching on turns them all on instead.
   * Existing tickets and CRs are untouched.
   */
  async setProductActive(cpId: string, isActive: boolean, clientId: string) {
    const cp = await this.ownedCp(cpId, clientId);
    const moduleIds = (await this.prisma.productModule.findMany({ where: { productId: cp.productId }, select: { id: true } })).map((m) => m.id);
    const allModulesOff = productOffForClient(moduleIds, cp.inactiveModuleIds);
    await this.prisma.customerCompanyProduct.update({
      where: { id: cpId },
      data: isActive
        ? { switchedOff: false, ...(allModulesOff ? { inactiveModuleIds: [] } : {}) }
        : { switchedOff: true },
    });
    return { switchedOff: !isActive };
  }

  /** Name (or clear) the one product manager for this client's product. Either scope. */
  async setProductManager(cpId: string, userId: string | null | undefined, clientId: string) {
    await this.ownedCp(cpId, clientId);
    if (userId) await assertAssignableManager(this.prisma, userId, clientId, 'project manager');
    await this.prisma.customerCompanyProduct.update({ where: { id: cpId }, data: { productManagerId: userId || null } });
    return { productManagerId: userId || null };
  }

  /** Record how the client runs this product (S/4HANA deployment model). Either scope, any client type. */
  async setDeploymentModel(cpId: string, model: string | null | undefined, clientId: string) {
    await this.ownedCp(cpId, clientId);
    await this.prisma.customerCompanyProduct.update({ where: { id: cpId }, data: { deploymentModel: model || null } });
    return { deploymentModel: model || null };
  }

  /**
   * Whether this client's TRs need their Customer admin's approval before QA or
   * before PRD (TR Review) — two switches (client request). S/4HANA only; saves
   * on click. Takes effect on every TR not yet past that step — the transports
   * service reads it live.
   */
  async setTrApproval(cpId: string, stage: 'QA' | 'PRD', required: boolean, clientId: string) {
    await this.ownedCp(cpId, clientId);
    const data = stage === 'QA' ? { trQaApproval: required } : { trPrdApproval: required };
    await this.prisma.customerCompanyProduct.update({ where: { id: cpId }, data });
    return data;
  }

  async removeProduct(cpId: string, clientId: string) {
    const cp = await this.ownedCp(cpId, clientId);
    await this.prisma.customerCompanyProduct.delete({ where: { id: cpId } });
    // Drop this client's consultants for the product too, so re-adding it later
    // starts fresh from the product's module mapping (not the old snapshot).
    await this.prisma.customerConsultant.deleteMany({ where: { customerCompanyId: cp.customerCompanyId, productId: cp.productId } });
    await this.prisma.customerTechConsultant.deleteMany({ where: { customerCompanyId: cp.customerCompanyId, productId: cp.productId } });
    // The product's monthly ledger has no owner any more.
    await this.prisma.supportHoursLedger.deleteMany({ where: { scope: 'PRODUCT', ownerId: cpId } });
    return { message: 'Product removed from company' };
  }

  // ---- contract scope (product-specific vs one shared customer contract) -----

  /** Live view of a shared customer contract: period, hours + visits used/left. */
  private async contractView(c: CustomerCompany, ticketHours = 0, hideMoney = false) {
    const now = Date.now();
    // Same two sources as a per-product pool: directly logged usage + ticket worklogs.
    const loggedHours = Number(c.contractHoursUsed);
    const hoursUsed = loggedHours + ticketHours;
    // Unlimited coverage has no allocation at all — nothing to spend down.
    const allocHours = c.contractHoursUnlimited ? null : c.contractHours;
    const contractVisitsNow = c.contractVisits == null ? 0 : await this.visitsThisMonth({ companyId: c.id });
    return {
      // IMPLEMENTATION = no contract at all; the screens and the customer's My
      // Products read this before anything below.
      clientType: c.clientType as ClientType,
      scope: c.contractScope,
      coverageType: c.contractCoverageType,
      start: c.contractStart,
      end: c.contractEnd,
      hoursUnlimited: c.contractHoursUnlimited,
      hours: allocHours,
      visits: c.contractVisits,
      monthlyCost: hideMoney || c.contractMonthlyCost == null ? null : Number(c.contractMonthlyCost),
      // The purchase order this contract was raised against. Deliberately NOT
      // withheld from a non-Admin the way the money is: a PO number and its
      // invoice are the paperwork a consultant may legitimately need to quote,
      // and neither states what the client pays.
      poNumber: c.contractPoNumber,
      poFileUrl: c.contractPoFileUrl,
      poFileName: c.contractPoFileName,
      period: {
        pct: this.pctElapsed(c.contractStart, c.contractEnd),
        daysLeft: this.daysLeft(c.contractEnd),
        active: c.contractEnd ? c.contractEnd.getTime() > now : true,
      },
      hoursPool: {
        unlimited: c.contractHoursUnlimited,
        allocated: allocHours, used: hoursUsed,
        left: allocHours == null ? null : Math.max(0, allocHours - hoursUsed),
        fromLogged: loggedHours,
        fromTickets: ticketHours,
      },
      // Per month, like the per-product pool (see visitsThisMonth).
      visitsPool: {
        allocated: c.contractVisits, used: contractVisitsNow,
        left: c.contractVisits == null ? null : Math.max(0, c.contractVisits - contractVisitsNow),
      },
      // Period / carry-forward / excess config + (MONTHLY) this month's availability.
      support: await this.buildSupportView({
        scope: 'CONTRACT', ownerId: c.id, clientId: c.clientId,
        period: c.contractHoursPeriod, unlimited: c.contractHoursUnlimited, hours: allocHours,
        carryForward: c.contractCarryForward, allowExcess: c.contractAllowExcess, excessRate: c.contractExcessRate,
        toleranceHours: c.contractToleranceHours,
        allowTicketsAfterHours: c.contractAllowTicketsAfterHours,
      }, hideMoney),
      services: servicesView({
        thirdPartyIntegration: c.contractThirdPartyIntegration, planRollout: c.contractPlanRollout,
        crApplicable: c.contractCrApplicable, crMaxPerMonth: c.contractCrMaxPerMonth, crMaxHours: c.contractCrMaxHours,
      }),
    };
  }

  /** `contractView` with the ticket-logged hours for the whole company folded in. */
  private async contractViewFor(c: CustomerCompany, hideMoney = false) {
    const logged = await this.ticketHours(c.id, c.clientId);
    return this.contractView(c, this.hoursSince(logged.all, c.contractStart), hideMoney);
  }


  async getContract(companyId: string, clientId: string, hideMoney = false) {
    const c = await this.ownedCompany(companyId, clientId);
    const links = await this.prisma.customerCompanyProduct.findMany({ where: { customerCompanyId: companyId }, select: { productId: true } });
    return { ...(await this.contractViewFor(c, hideMoney)), productIds: links.map((l) => l.productId) };
  }

  /**
   * Every product's terms back to an unconfigured purchase — the state a freshly
   * assigned product is in. The purchase row itself survives: it is what says the
   * client owns the product at all, and the switch is a reset of terms, not a
   * withdrawal of coverage. `hoursUsed` / `visitsUsed` are left alone too — they
   * record work that really was done, and are not terms anyone re-enters.
   */
  /**
   * Switch what a client bought. Confirmed in the Edit Client dialog, because
   * going to IMPLEMENTATION clears every AMC term: the shared contract
   * (`BLANK_CONTRACT`, PO invoice unlinked) and each product's terms
   * (`resetProductTerms`), with the scope back on PRODUCT. Going back to AMC
   * starts per product with those blank terms for the admin to enter. Products,
   * consultants, managers, module switches, hours/visits already used and every
   * ticket are untouched either way. A re-send of the current type is a no-op.
   */
  async setClientType(companyId: string, type: ClientType, clientId: string) {
    const company = await this.ownedCompany(companyId, clientId);
    if (company.clientType === type) return { clientType: type };
    // Between two services-only types (Implementation / Integration / Job Work)
    // there are no AMC terms to clear — just relabel.
    if (type !== 'AMC' && isServicesOnly(company)) {
      await this.prisma.customerCompany.update({ where: { id: companyId }, data: { clientType: type } });
    } else if (type !== 'AMC') {
      if (company.contractPoFileUrl) await this.deletePoFile(company.contractPoFileUrl);
      await this.resetProductTerms(companyId);
      await this.prisma.customerCompany.update({
        where: { id: companyId },
        data: { ...BLANK_CONTRACT, clientType: type, contractScope: 'PRODUCT', contractAlertSentAt: null },
      });
    } else {
      await this.prisma.customerCompany.update({
        where: { id: companyId },
        data: { clientType: type, contractScope: 'PRODUCT' },
      });
    }
    return { clientType: type };
  }

  /**
   * An Implementation client's contract services — the one part of a contract it
   * keeps. Stored on the client-level `contract*` columns a shared contract uses,
   * which is what `cr-limits.ts` reads for it. AMC clients save these with their
   * terms instead, so this route refuses them rather than writing a second copy.
   * Absent = keep, explicit null clears; CR applicable off clears both limits.
   */
  async setClientServices(companyId: string, dto: SetClientServicesDto, clientId: string) {
    const company = await this.ownedCompany(companyId, clientId);
    if (!isServicesOnly(company)) {
      throw new BadRequestException('Contract services of an AMC client are saved with its terms.');
    }
    const data: Prisma.CustomerCompanyUpdateInput = {};
    if (dto.thirdPartyIntegration !== undefined) data.contractThirdPartyIntegration = dto.thirdPartyIntegration;
    if (dto.planRollout !== undefined) data.contractPlanRollout = dto.planRollout;
    if (dto.crApplicable !== undefined) data.contractCrApplicable = dto.crApplicable;
    if (dto.crMaxPerMonth !== undefined) data.contractCrMaxPerMonth = dto.crMaxPerMonth;
    if (dto.crMaxHours !== undefined) data.contractCrMaxHours = dto.crMaxHours;
    if (dto.crApplicable === false) { data.contractCrMaxPerMonth = null; data.contractCrMaxHours = null; }
    await this.prisma.customerCompany.update({ where: { id: companyId }, data });
    return this.getContract(companyId, clientId);
  }

  private async resetProductTerms(companyId: string) {
    const rows = await this.prisma.customerCompanyProduct.findMany({
      where: { customerCompanyId: companyId },
      select: { id: true, poFileUrl: true },
    });
    for (const row of rows) {
      if (row.poFileUrl) await this.deletePoFile(row.poFileUrl);
    }
    await this.prisma.customerCompanyProduct.updateMany({
      where: { customerCompanyId: companyId },
      data: BLANK_PRODUCT_TERMS,
    });
  }

  async setContract(companyId: string, dto: SetContractDto, clientId: string, actorId?: string) {
    const company = await this.ownedCompany(companyId, clientId);
    this.assertAmc(company);

    // Changing scope moves which pool governs the client, so the contract they
    // are arriving at starts from nothing: its terms, purchase order, invoice and
    // support-hours settings are blanked and have to be entered afresh. Carrying
    // them over resurrected figures nobody had agreed for this contract. Only the
    // scope being *entered* is reset — leaving one alone until it is next arrived
    // at keeps the rule true in both directions without destroying more than the
    // switch actually invalidates. Consultants are untouched, deliberately.
    const switched = company.contractScope !== dto.scope;

    if (dto.scope === 'CUSTOMER') {
      if (dto.start && dto.end) this.assertRange(new Date(dto.start), new Date(dto.end));
      if (switched && company.contractPoFileUrl) await this.deletePoFile(company.contractPoFileUrl);
      const coverageType = dto.coverageType ?? (switched ? 'AMC' : company.contractCoverageType);
      // The stored values a partial payload falls back to. After a switch there
      // is nothing to fall back to, so they read as the blanks.
      const baseUnlimited = switched ? false : company.contractHoursUnlimited;
      const baseHours = switched ? null : company.contractHours;
      /**
       * A partial payload moves only what it carries: an absent field is left
       * alone, an explicit `null` clears it. That is what lets the Contract type
       * switch write `{ scope: 'CUSTOMER' }` on its own and keep the terms the
       * client already has — sending that used to null the dates, the visits and
       * the amount, which is why the screen had to defer the switch to a second
       * Save contract press.
       */
      const data: Prisma.CustomerCompanyUpdateInput = {
        contractScope: 'CUSTOMER',
        contractAlertSentAt: null, // re-arm the "running low" alert on any change
        ...(switched ? BLANK_CONTRACT : {}),
      };
      if (dto.coverageType) data.contractCoverageType = dto.coverageType;
      if (dto.start !== undefined) data.contractStart = dto.start ? new Date(dto.start) : null;
      if (dto.end !== undefined) {
        data.contractEnd = dto.end ? new Date(dto.end) : null;
        // A new end date is a new deadline to warn about; any other save leaves
        // the expiry warning alone so it isn't sent twice for the same date.
        if ((data.contractEnd as Date | null)?.getTime() !== company.contractEnd?.getTime()) {
          data.contractExpiryAlertSentAt = null;
          data.contractExpiryReminderDays = null;
        }
      }
      if (dto.visits !== undefined) data.contractVisits = dto.visits;
      // Support hours are re-resolved only when the payload actually carries the
      // Unlimited/Limited choice. A bare switch keeps the stored pool, and never
      // demands one from a client who has no customer contract yet.
      // Track the effective pool so the ledger step below sees the same figures.
      let effUnlimited = baseUnlimited;
      let effHours = baseHours;
      if (dto.hoursUnlimited !== undefined || dto.hours !== undefined) {
        // Warranty is free support, so it defaults to Unlimited; AMC keeps
        // whatever the contract already had.
        const pool = this.resolveHoursPool(
          dto.hoursUnlimited,
          dto.hours ?? undefined,
          coverageType === 'WARRANTY' ? true : baseUnlimited,
          baseHours,
        );
        data.contractHours = pool.hours;
        data.contractHoursUnlimited = pool.unlimited;
        effUnlimited = pool.unlimited;
        effHours = pool.hours;
      }
      // A warranty period is free, so it never carries a contract amount —
      // switching onto warranty clears a stale one whatever the caller sent.
      if (coverageType !== 'AMC') data.contractMonthlyCost = null;
      else if (dto.monthlyCost !== undefined) data.contractMonthlyCost = dto.monthlyCost;
      // Support-hours config (period / carry-forward / excess / rate), same
      // absent=keep, explicit-null=clear rule as the rest of the contract terms.
      if (dto.hoursPeriod !== undefined) data.contractHoursPeriod = dto.hoursPeriod;
      if (dto.carryForward !== undefined) data.contractCarryForward = dto.carryForward;
      if (dto.allowExcess !== undefined) data.contractAllowExcess = dto.allowExcess;
      if (dto.excessRate !== undefined) data.contractExcessRate = dto.excessRate;
      if (dto.toleranceHours !== undefined) data.contractToleranceHours = dto.toleranceHours;
      if (dto.allowTicketsAfterHours !== undefined) data.contractAllowTicketsAfterHours = dto.allowTicketsAfterHours;
      if (dto.thirdPartyIntegration !== undefined) data.contractThirdPartyIntegration = dto.thirdPartyIntegration;
      if (dto.planRollout !== undefined) data.contractPlanRollout = dto.planRollout;
      if (dto.crApplicable !== undefined) data.contractCrApplicable = dto.crApplicable;
      if (dto.crMaxPerMonth !== undefined) data.contractCrMaxPerMonth = dto.crMaxPerMonth;
      if (dto.crMaxHours !== undefined) data.contractCrMaxHours = dto.crMaxHours;
      // CR switched off → its limits go too, whatever the caller sent.
      if (dto.crApplicable === false) { data.contractCrMaxPerMonth = null; data.contractCrMaxHours = null; }
      await this.prisma.customerCompany.update({ where: { id: companyId }, data });
      // Keep the current month's ledger allocation in step with a MONTHLY figure.
      const effPeriod = dto.hoursPeriod ?? (switched ? 'FULL_AMC' : company.contractHoursPeriod);
      const effCarry = dto.carryForward ?? (switched ? false : company.contractCarryForward);
      if (effPeriod === 'MONTHLY' && !effUnlimited && effHours != null) {
        await this.refreshLedgerAllocation('CONTRACT', companyId, clientId, effHours, effCarry);
      }
      // The ticked products are exactly what this contract covers.
      if (dto.productIds) {
        const valid = await this.prisma.product.findMany({ where: { id: { in: dto.productIds }, clientId }, select: { id: true } });
        const ids = valid.map((v) => v.id);
        for (const id of ids) {
          await this.prisma.customerCompanyProduct.upsert({
            where: { customerCompanyId_productId: { customerCompanyId: companyId, productId: id } },
            update: { status: 'ACTIVE' },
            create: { customerCompanyId: companyId, productId: id, status: 'ACTIVE' },
          });
        }
        await this.prisma.customerCompanyProduct.deleteMany({ where: { customerCompanyId: companyId, productId: { notIn: ids } } });
        // Also drop consultants for products no longer covered, so re-adding re-seeds.
        await this.prisma.customerConsultant.deleteMany({ where: { customerCompanyId: companyId, productId: { not: null, notIn: ids } } });
      }
    } else {
      await this.prisma.customerCompany.update({ where: { id: companyId }, data: { contractScope: 'PRODUCT' } });
      // Arriving at per-product scope, each product's own terms are what the
      // admin now has to enter, so each starts blank. The purchases themselves
      // stay — losing them would drop the client's coverage, not reset it.
      if (switched) await this.resetProductTerms(companyId);
    }
    return this.getContract(companyId, clientId);
  }

  // ---- purchase order: the number and its invoice ---------------------------
  //
  // Both save on their own, the moment they are entered — neither waits for the
  // Save press the terms beside them use. That is deliberate: a PO and its
  // invoice are paperwork attached to a contract rather than terms of it, and
  // half-entering one, navigating away and finding it gone is not a trade anyone
  // would make. It also keeps them off `updateTerms`, which normalises the
  // coverage window and re-activates the row on every call — side effects that
  // have no business firing because someone typed a PO number.

  async setContractPoNumber(companyId: string, clientId: string, poNumber?: string | null) {
    this.assertAmc(await this.ownedCompany(companyId, clientId));
    await this.prisma.customerCompany.update({
      where: { id: companyId },
      data: { contractPoNumber: poNumber?.trim() || null },
    });
    return this.getContract(companyId, clientId);
  }

  async setProductPoNumber(cpId: string, clientId: string, poNumber?: string | null) {
    await this.assertCpAmc(cpId, clientId);
    return this.prisma.customerCompanyProduct.update({
      where: { id: cpId },
      data: { poNumber: poNumber?.trim() || null },
      select: { id: true, poNumber: true, poFileUrl: true, poFileName: true },
    });
  }


  /**
   * The PO invoice is a file, so it cannot ride the contract's JSON body — it
   * gets a multipart route of its own, on the same template as the client logo:
   * store the served path, keep the name the admin uploaded, and unlink the file
   * being replaced so the disk does not fill with orphans.
   *
   * Which pair is written follows the contract scope, exactly as the terms do —
   * one invoice for a shared customer contract, one per product otherwise.
   */
  async setContractPoInvoice(
    companyId: string, clientId: string, file: { url: string; name: string },
  ) {
    const c = await this.ownedCompany(companyId, clientId);
    this.assertAmc(c);
    if (c.contractPoFileUrl) await this.deletePoFile(c.contractPoFileUrl);
    await this.prisma.customerCompany.update({
      where: { id: companyId },
      data: { contractPoFileUrl: file.url, contractPoFileName: file.name },
    });
    return this.getContract(companyId, clientId);
  }

  async clearContractPoInvoice(companyId: string, clientId: string) {
    const c = await this.ownedCompany(companyId, clientId);
    if (c.contractPoFileUrl) await this.deletePoFile(c.contractPoFileUrl);
    await this.prisma.customerCompany.update({
      where: { id: companyId },
      data: { contractPoFileUrl: null, contractPoFileName: null },
    });
    return this.getContract(companyId, clientId);
  }

  async setProductPoInvoice(cpId: string, clientId: string, file: { url: string; name: string }) {
    const cp = await this.assertCpAmc(cpId, clientId);
    if (cp.poFileUrl) await this.deletePoFile(cp.poFileUrl);
    return this.prisma.customerCompanyProduct.update({
      where: { id: cpId },
      data: { poFileUrl: file.url, poFileName: file.name },
      select: { id: true, poNumber: true, poFileUrl: true, poFileName: true },
    });
  }

  async clearProductPoInvoice(cpId: string, clientId: string) {
    const cp = await this.ownedCp(cpId, clientId);
    if (cp.poFileUrl) await this.deletePoFile(cp.poFileUrl);
    return this.prisma.customerCompanyProduct.update({
      where: { id: cpId },
      data: { poFileUrl: null, poFileName: null },
      select: { id: true, poNumber: true, poFileUrl: true, poFileName: true },
    });
  }

  /** Best-effort unlink of a replaced/removed invoice — mirrors deleteLogoFile. */
  private async deletePoFile(fileUrl: string) {
    try {
      await unlink(join(process.cwd(), fileUrl.replace(/^\//, '')));
    } catch {
      // best-effort cleanup — the file may already be gone
    }
  }

  /** Contract view for the signed-in customer (drives their My Products layout). */
  async myContract(companyId: string, clientId: string) {
    const c = await this.prisma.customerCompany.findFirst({ where: { id: companyId, clientId } });
    if (!c) return { scope: 'PRODUCT' as const };
    return this.contractViewFor(c);
  }

  /** Log support hours / a site visit against the shared customer contract pool. */
  async logContractUsage(companyId: string, dto: { hours?: number; visits?: number }, clientId: string) {
    this.assertScope(await this.ownedCompany(companyId, clientId), 'CUSTOMER');
    await this.assertHoursWithinAllowance(clientId, companyId, null, dto.hours ?? 0);
    const c = await this.prisma.customerCompany.update({
      where: { id: companyId },
      data: { contractHoursUsed: { increment: dto.hours ?? 0 }, contractVisitsUsed: { increment: dto.visits ?? 0 } },
    });
    // MONTHLY contracts track usage in the ledger; no-op otherwise.
    await this.adjustLoggedHours(clientId, companyId, null, dto.hours ?? 0, new Date());
    await this.alertIfHoursLow(clientId, companyId, null);
    return this.contractViewFor(c);
  }

  /** Renew the customer contract into a fresh period (resets used hours/visits). */
  async renewContract(companyId: string, dto: RenewContractDto, clientId: string) {
    const c = await this.ownedCompany(companyId, clientId);
    // Renewing must not be a back door that flips a per-product customer over.
    this.assertScope(c, 'CUSTOMER');
    const start = new Date();
    const pool = this.resolveHoursPool(dto.hoursUnlimited, dto.hours, c.contractHoursUnlimited, c.contractHours);
    const updated = await this.prisma.customerCompany.update({
      where: { id: companyId },
      data: {
        contractScope: 'CUSTOMER',
        contractStart: start,
        contractEnd: monthsAfter(start, dto.months),
        contractHours: pool.hours,
        contractHoursUnlimited: pool.unlimited,
        contractVisits: dto.visits ?? c.contractVisits,
        contractMonthlyCost:
          c.contractCoverageType === 'AMC' ? (dto.monthlyCost ?? c.contractMonthlyCost) : null,
        contractHoursUsed: 0,
        contractVisitsUsed: 0,
        contractAlertSentAt: null,
        contractExpiryAlertSentAt: null,
        contractExpiryReminderDays: null,
      },
    });
    // A renewal starts a clean month for a MONTHLY contract.
    if (updated.contractHoursPeriod === 'MONTHLY' && !updated.contractHoursUnlimited && updated.contractHours != null) {
      await this.resetLedgerForRenewal('CONTRACT', companyId, clientId, updated.contractHours);
    }
    await this.notifyCompanyAdmins(companyId, clientId, {
      type: 'CONTRACT', title: 'Support contract renewed',
      body: `Your support contract is active until ${updated.contractEnd?.toDateString()}.`,
    });
    return this.contractViewFor(updated);
  }

  async listCompanyProducts(companyId: string, clientId: string, hideMoney = false) {
    await this.ownedCompany(companyId, clientId);
    const [rows, agents, logged] = await Promise.all([
      this.prisma.customerCompanyProduct.findMany({ where: { customerCompanyId: companyId }, include: { product: { include: { modules: { select: { id: true } } } }, productManager: MANAGER_SELECT }, orderBy: { createdAt: 'asc' } }),
      this.agentsByProduct(companyId, clientId),
      this.ticketHours(companyId, clientId),
    ]);
    return Promise.all(rows.map((r) => this.toView(
      r,
      clientId,
      agents.byProduct.get(r.productId) ?? agents.defaults,
      this.hoursSince(logged.byProduct.get(r.productId), r.amcStart),
      hideMoney,
    )));
  }

  // ---- customer: my products, catalogue, requests ----------------------------

  async listMyProducts(clientId: string, companyId: string) {
    const [rows, logged] = await Promise.all([
      this.prisma.customerCompanyProduct.findMany({ where: { customerCompanyId: companyId, customerCompany: { clientId } }, include: { product: { include: { modules: { select: { id: true } } } }, productManager: MANAGER_SELECT }, orderBy: { createdAt: 'asc' } }),
      this.ticketHours(companyId, clientId),
    ]);
    // No consultants on the customer's view: routing hands a ticket to whoever
    // on the list is free (or nobody), so naming the primaries promised the
    // client an agent they may not get — and production usernames are bare
    // employee numbers. Withheld here, not just hidden in the UI. The ticket
    // itself names the agent once one is assigned.
    return Promise.all(rows.map((r) => this.toView(
      r,
      clientId,
      [],
      this.hoursSince(logged.byProduct.get(r.productId), r.amcStart),
    )));
  }

  /**
   * The read-only support-hours figure the ticket form shows the moment a product
   * is picked ("86 / 100 hrs spent"). Follows the customer's contract scope: their
   * one shared pool when they are on a customer contract, otherwise the product's
   * own warranty/AMC pool. Never throws — an unknown product just has no pool.
   */
  async productSupportHours(clientId: string, companyId: string, productId: string) {
    const company = await this.prisma.customerCompany.findFirst({ where: { id: companyId, clientId } });
    if (!company || isServicesOnly(company)) return { hasPool: false as const, allocated: null, used: 0, left: null };
    const logged = await this.ticketHours(companyId, clientId);

    if (company.contractScope === 'CUSTOMER') {
      const allocated = company.contractHoursUnlimited ? null : company.contractHours;
      // MONTHLY: the pool is this calendar month's ledger row (allocation + any
      // carried-in), not the whole-term counter.
      if (company.contractHoursPeriod === 'MONTHLY' && allocated != null) {
        const m = await this.monthlyAvailability({
          scope: 'CONTRACT', ownerId: company.id, clientId, hours: allocated, carryForward: company.contractCarryForward,
        });
        const cap = m.allocated + m.carriedIn;
        return {
          hasPool: true, unlimited: false, scope: 'CUSTOMER' as const, coverage: company.contractCoverageType,
          allocated: cap, used: m.used, left: Math.max(0, cap - m.used),
        };
      }
      // FULL_AMC: one pool covers every product, so unrouted ticket time counts too.
      const used = Number(company.contractHoursUsed) + this.hoursSince(logged.all, company.contractStart);
      return {
        hasPool: allocated != null,
        unlimited: company.contractHoursUnlimited,
        scope: 'CUSTOMER' as const,
        coverage: company.contractCoverageType,
        allocated,
        used,
        left: allocated == null ? null : Math.max(0, allocated - used),
      };
    }

    const cp = await this.prisma.customerCompanyProduct.findFirst({ where: { customerCompanyId: companyId, productId } });
    if (!cp) return { hasPool: false as const, allocated: null, used: 0, left: null };
    const paidPhase = cp.amcType === 'PAID';
    const unlimited = paidPhase ? cp.paidAmcHoursUnlimited : cp.freeAmcHoursUnlimited;
    const allocated = unlimited ? null : paidPhase ? cp.paidAmcHours : cp.freeAmcHours;
    const coverage = cp.amcType === 'PAID' ? 'AMC' : 'WARRANTY';
    if (cp.amcHoursPeriod === 'MONTHLY' && allocated != null) {
      const m = await this.monthlyAvailability({
        scope: 'PRODUCT', ownerId: cp.id, clientId, hours: allocated, carryForward: cp.amcCarryForward,
      });
      const cap = m.allocated + m.carriedIn;
      return {
        hasPool: true, unlimited: false, scope: 'PRODUCT' as const, coverage,
        allocated: cap, used: m.used, left: Math.max(0, cap - m.used),
      };
    }
    const used = Number(cp.hoursUsed) + this.hoursSince(logged.byProduct.get(productId), cp.amcStart);
    return {
      hasPool: allocated != null,
      unlimited,
      scope: 'PRODUCT' as const,
      coverage,
      allocated,
      used,
      left: allocated == null ? null : Math.max(0, allocated - used),
    };
  }

  /** Active provider products the customer doesn't already own or have pending. */
  async requestableProducts(clientId: string, companyId: string) {
    const [owned, pending, products] = await Promise.all([
      this.prisma.customerCompanyProduct.findMany({ where: { customerCompanyId: companyId }, select: { productId: true } }),
      this.prisma.productRequest.findMany({ where: { customerCompanyId: companyId, status: 'PENDING' }, select: { productId: true } }),
      this.prisma.product.findMany({ where: { clientId, isActive: true }, orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, code: true, description: true } }),
    ]);
    const taken = new Set([...owned.map((o) => o.productId), ...pending.map((p) => p.productId)]);
    return products.filter((p) => !taken.has(p.id));
  }

  async createRequest(clientId: string, companyId: string, dto: CreateProductRequestDto, userId: string) {
    const product = await this.prisma.product.findFirst({ where: { id: dto.productId, clientId } });
    if (!product) throw new NotFoundException('Product not found');
    const already = await this.prisma.customerCompanyProduct.findFirst({ where: { customerCompanyId: companyId, productId: dto.productId } });
    if (already) throw new ConflictException('You already use this product');
    const dup = await this.prisma.productRequest.findFirst({ where: { customerCompanyId: companyId, productId: dto.productId, status: 'PENDING' } });
    if (dup) throw new ConflictException('A request for this product is already pending');

    const req = await this.prisma.productRequest.create({
      data: { clientId, customerCompanyId: companyId, productId: dto.productId, note: dto.note?.trim() || null, requestedById: userId },
    });
    const company = await this.prisma.customerCompany.findUnique({ where: { id: companyId }, select: { name: true, accountManagerId: true } });
    await this.alertRequestDeciders(clientId, company?.accountManagerId ?? null, {
      type: 'PRODUCT_REQUEST', title: 'New product request',
      body: `${company?.name ?? 'A customer'} requested ${product.name}.${req.note ? ` Note: ${req.note}` : ''}`,
      link: '/admin/product-requests',
    });
    return req;
  }

  /**
   * Who decides a client's product request: every tenant Admin, plus that
   * client's account manager (any active internal staff user). Each gets a bell
   * and an email - one send per person, so no address is exposed to another.
   * Best-effort: a mail failure never fails the request.
   */
  private async alertRequestDeciders(
    clientId: string, accountManagerId: string | null,
    n: { type: string; title: string; body: string; link: string },
  ) {
    const people = await this.prisma.user.findMany({
      where: {
        clientId, isActive: true, customerCompanyId: null,
        OR: [
          { userRoles: { some: { role: { name: 'Admin' } } } },
          ...(accountManagerId ? [{ id: accountManagerId }] : []),
        ],
      },
      select: { id: true, email: true, name: true, username: true },
    });
    if (!people.length) return;
    await this.notifications.notifyMany(people.map((p) => p.id), { clientId, ...n });
    if (!(await this.mailer.isConfigured(clientId))) return;
    const orgName = await this.orgName(clientId);
    const seen = new Set<string>();
    for (const p of people) {
      const email = p.email?.trim();
      if (!email || seen.has(email.toLowerCase())) continue;
      seen.add(email.toLowerCase());
      const { subject, html, text } = await this.emailTemplates.render(clientId, 'PRODUCT_REQUESTED', 'PRODUCT_REQUEST_DECIDERS', {
        vars: { title: n.title, summary: n.body }, greetName: p.name || p.username, linkUrl: portalLink(n.link), orgName,
      });
      try {
        await this.mailer.sendMail({ to: email, subject, html, text }, clientId);
      } catch { /* best-effort */ }
    }
  }

  /** The tenant's name, for an email's "<name> Support Team" sign-off. */
  private async orgName(clientId: string) {
    const c = await this.prisma.client.findUnique({ where: { id: clientId }, select: { name: true } }).catch(() => null);
    return c?.name ?? null;
  }

  async listMyRequests(companyId: string, clientId: string) {
    return this.prisma.productRequest.findMany({
      where: { customerCompanyId: companyId, clientId },
      include: { product: { select: { name: true, code: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** A customer asking to renew/extend service on an expiring or expired product. */
  async requestRenewal(cpId: string, clientId: string, companyId: string) {
    const cp = await this.prisma.customerCompanyProduct.findFirst({
      where: { id: cpId, customerCompanyId: companyId, customerCompany: { clientId } },
      include: { product: true },
    });
    if (!cp) throw new NotFoundException('Customer product not found');
    const company = await this.prisma.customerCompany.findUnique({ where: { id: companyId }, select: { name: true } });
    const admins = await this.prisma.user.findMany({
      where: { clientId, isActive: true, userRoles: { some: { role: { name: 'Admin' } } } },
      select: { id: true },
    });
    await this.notifications.notifyMany(admins.map((a) => a.id), {
      clientId, type: 'PRODUCT_RENEWAL', title: 'AMC renewal requested',
      body: `${company?.name ?? 'A customer'} wants to renew service for ${cp.product?.name}.`,
    });
    return { message: 'Renewal request sent to your provider' };
  }

  // ---- provider: request queue -----------------------------------------------

  /**
   * Which requests a viewer may see and decide: all of the tenant's for an
   * Admin; otherwise only those of clients they are the account manager of.
   */
  private requestScope(clientId: string, actor: { id: string; roles: string[] }): Prisma.ProductRequestWhereInput {
    if (actor.roles.includes('Admin')) return { clientId };
    return { clientId, customerCompany: { accountManagerId: actor.id } };
  }

  async requestsAccess(clientId: string, actor: { id: string; roles: string[] }) {
    if (actor.roles.includes('Admin')) return { allowed: true };
    const managed = await this.prisma.customerCompany.count({ where: { clientId, accountManagerId: actor.id } });
    return { allowed: managed > 0 };
  }

  async listRequests(clientId: string, actor: { id: string; roles: string[] }) {
    return this.prisma.productRequest.findMany({
      where: this.requestScope(clientId, actor),
      include: { product: { select: { name: true, code: true } }, customerCompany: { select: { name: true } } },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });
  }

  async grantRequest(requestId: string, dto: GrantRequestDto, clientId: string, actor: { id: string; roles: string[] }) {
    const actorId = actor.id;
    // Out of scope reads as not found, the same as another tenant's request.
    const req = await this.prisma.productRequest.findFirst({ where: { id: requestId, ...this.requestScope(clientId, actor) }, include: { product: true } });
    if (!req) throw new NotFoundException('Request not found');
    if (req.status !== 'PENDING') throw new BadRequestException('This request has already been decided');

    await this.assignProduct(req.customerCompanyId, { productId: req.productId, ...dto }, clientId);
    await this.prisma.productRequest.update({ where: { id: requestId }, data: { status: 'GRANTED', decidedById: actorId, decidedAt: new Date() } });
    await this.notifyCompanyAdmins(req.customerCompanyId, clientId, {
      type: 'PRODUCT_REQUEST', title: 'Product request approved',
      body: `${req.product?.name} is now available to you.`,
    });
    return { message: 'Request granted' };
  }

  async declineRequest(requestId: string, note: string | undefined, clientId: string, actor: { id: string; roles: string[] }) {
    const actorId = actor.id;
    const req = await this.prisma.productRequest.findFirst({ where: { id: requestId, ...this.requestScope(clientId, actor) }, include: { product: true } });
    if (!req) throw new NotFoundException('Request not found');
    if (req.status !== 'PENDING') throw new BadRequestException('This request has already been decided');
    await this.prisma.productRequest.update({ where: { id: requestId }, data: { status: 'DECLINED', decisionNote: note?.trim() || null, decidedById: actorId, decidedAt: new Date() } });
    await this.notifyCompanyAdmins(req.customerCompanyId, clientId, {
      type: 'PRODUCT_REQUEST', title: 'Product request declined',
      body: `Your request for ${req.product?.name} was declined${note ? `: ${note.trim()}` : ''}.`,
    });
    return { message: 'Request declined' };
  }

  // ---- the client's technical consultants per technical assistance category ----

  async listTechConsultants(companyId: string, clientId: string) {
    await this.ownedCompany(companyId, clientId);
    return this.prisma.customerTechConsultant.findMany({
      where: { customerCompanyId: companyId, clientId },
      orderBy: { sortOrder: 'asc' },
      select: { productId: true, category: true, userId: true },
    });
  }

  /**
   * Replace one client product's technical assistance categories: the ones
   * sent are the ones ticked for this client (only those reach its tickets),
   * each with its consultants — the first is its head.
   */
  async setTechConsultants(
    companyId: string, productId: string,
    categories: { category: string; userIds: string[] }[], clientId: string,
  ) {
    await this.ownedCompany(companyId, clientId);
    const product = await this.prisma.product.findFirst({ where: { id: productId, clientId }, select: { techCategories: true } });
    if (!product) throw new NotFoundException('Product not found');
    if (categories.some((c) => !product.techCategories.includes(c.category))) {
      throw new BadRequestException('That category does not apply to this product — add it on the product screen first');
    }
    const userIds = [...new Set(categories.flatMap((c) => c.userIds))];
    const staff = await this.prisma.user.count({ where: { id: { in: userIds }, clientId, customerCompanyId: null } });
    if (staff !== userIds.length) throw new BadRequestException('A technical consultant must be a staff user');
    const cp = await this.prisma.customerCompanyProduct.findFirst({
      where: { customerCompanyId: companyId, productId }, select: { id: true },
    });
    if (!cp) throw new NotFoundException('This client does not have that product');
    await this.prisma.$transaction([
      this.prisma.customerCompanyProduct.update({
        where: { id: cp.id }, data: { techCategories: [...new Set(categories.map((c) => c.category))] },
      }),
      this.prisma.customerTechConsultant.deleteMany({ where: { customerCompanyId: companyId, productId } }),
      this.prisma.customerTechConsultant.createMany({
        data: categories.flatMap((c) =>
          [...new Set(c.userIds)].map((userId, sortOrder) => ({
            clientId, customerCompanyId: companyId, productId, category: c.category, userId, sortOrder,
          }))),
      }),
    ]);
    return this.listTechConsultants(companyId, clientId);
  }

  // ---- customer-level consultants (auto-assignment overrides) ----------------

  async listCustomerConsultants(companyId: string, clientId: string) {
    await this.ownedCompany(companyId, clientId);
    const rows = await this.prisma.customerConsultant.findMany({ where: { customerCompanyId: companyId, clientId }, orderBy: { createdAt: 'asc' } });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, username: true, name: true } });
    const byId = new Map(users.map((u) => [u.id, u]));
    // `name` rides beside `username` so the consultant grids can show "Full name · username".
    return rows.map((r) => ({ id: r.id, userId: r.userId, username: byId.get(r.userId)?.username ?? null, name: byId.get(r.userId)?.name ?? null, productId: r.productId, moduleId: r.moduleId, track: r.track, isPrimary: r.isPrimary }));
  }

  async addCustomerConsultant(companyId: string, dto: AddCustomerConsultantDto, clientId: string) {
    await this.ownedCompany(companyId, clientId);
    const user = await this.prisma.user.findFirst({ where: { id: dto.userId, clientId } });
    if (!user) throw new NotFoundException('User not found');
    if (dto.moduleId && !dto.productId) throw new BadRequestException('A module needs its product');
    // A product's consultants follow its "Assign consultants" mode: per module,
    // or one whole-product row — never both (client request).
    if (dto.productId) {
      const product = await this.prisma.product.findFirst({ where: { id: dto.productId, clientId }, select: { consultantMode: true } });
      if (!product) throw new NotFoundException('Product not found');
      if (product.consultantMode === 'MODULES' && !dto.moduleId) {
        throw new BadRequestException('This product assigns consultants per module — pick the module');
      }
      if (product.consultantMode === 'PRODUCT' && dto.moduleId) {
        throw new BadRequestException('This product assigns consultants to the whole product, not per module');
      }
    }
    // A "cell" is a (product, module, track) group; one agent is primary per cell.
    const group = { customerCompanyId: companyId, productId: dto.productId ?? null, moduleId: dto.moduleId ?? null, track: dto.track ?? null };
    const existing = await this.prisma.customerConsultant.findMany({ where: group });
    const dup = existing.find((c) => c.userId === dto.userId);
    if (dup) return dup;
    const makePrimary = dto.isPrimary ?? existing.length === 0; // first in the cell is primary
    if (makePrimary && existing.length) await this.prisma.customerConsultant.updateMany({ where: group, data: { isPrimary: false } });
    return this.prisma.customerConsultant.create({ data: { clientId, userId: dto.userId, isPrimary: makePrimary, ...group } });
  }

  async removeCustomerConsultant(id: string, clientId: string) {
    const row = await this.prisma.customerConsultant.findFirst({ where: { id, clientId } });
    if (!row) throw new NotFoundException('Not found');
    await this.prisma.customerConsultant.delete({ where: { id } });
    // If the primary was removed, promote the next agent in the same cell.
    if (row.isPrimary) {
      const next = await this.prisma.customerConsultant.findFirst({
        where: { customerCompanyId: row.customerCompanyId, productId: row.productId, moduleId: row.moduleId, track: row.track },
        orderBy: { createdAt: 'asc' },
      });
      if (next) await this.prisma.customerConsultant.update({ where: { id: next.id }, data: { isPrimary: true } });
    }
    return { message: 'Removed' };
  }

  async setCustomerPrimary(id: string, clientId: string) {
    const row = await this.prisma.customerConsultant.findFirst({ where: { id, clientId } });
    if (!row) throw new NotFoundException('Not found');
    const group = { customerCompanyId: row.customerCompanyId, productId: row.productId, moduleId: row.moduleId, track: row.track };
    await this.prisma.$transaction([
      this.prisma.customerConsultant.updateMany({ where: group, data: { isPrimary: false } }),
      this.prisma.customerConsultant.update({ where: { id }, data: { isPrimary: true } }),
    ]);
    return { message: 'Primary updated' };
  }

  /**
   * Whether this client's tickets are auto-routed at all. Off means every ticket
   * they raise lands unassigned for a manager to pick — regardless of
   * contractScope, which is why the flag carries no contract* prefix. A ticket
   * with no company (staff-raised) is never auto-routed, so it reads false.
   */
  async autoAssignEnabled(clientId: string, customerCompanyId: string | null): Promise<boolean> {
    if (!customerCompanyId) return false;
    const company = await this.prisma.customerCompany.findFirst({
      where: { id: customerCompanyId, clientId },
      select: { autoAssignTickets: true },
    });
    return company?.autoAssignTickets ?? false;
  }

  /**
   * Auto-routing's two client steps (client request), in order: (1) the
   * client's own consultants for this product — the module's row when the
   * product is assigned per module (`moduleId` given), the whole-product row
   * when it is assigned as a whole (`moduleId` null) — then (2) the client's
   * default consultants. Each step offers only the ticket's issue type (Others =
   * every track that is neither Technical nor Functional) in priority order —
   * primary first, then the order they were added — and `pick` takes the
   * least-loaded agent below the organization's max. Null means "go on to the
   * Products screen".
   */
  async resolveCustomerConsultant(
    clientId: string, customerCompanyId: string | null,
    productId: string | null, moduleId: string | null, track: IssueType,
    pick: AgentPicker,
  ): Promise<string | null> {
    if (!customerCompanyId) return null;
    const rows = await this.prisma.customerConsultant.findMany({
      where: { clientId, customerCompanyId },
      orderBy: { createdAt: 'asc' },
    });
    if (!rows.length) return null;
    const inTrack = (r: typeof rows[number]) =>
      track === 'OTHERS' ? r.track !== 'TECHNICAL' && r.track !== 'FUNCTIONAL' : r.track === track;
    const step = (list: typeof rows) =>
      pick(list.filter(inTrack).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map((r) => r.userId));
    return (
      (productId ? step(rows.filter((r) => r.productId === productId && r.moduleId === moduleId)) : null)
      ?? step(rows.filter((r) => !r.productId && !r.moduleId))
    );
  }

  // ---- monthly ledger roll-forward (called by the timer) ---------------------

  /**
   * Open the current month for every MONTHLY support-hours pool that has no row
   * yet, carrying the previous month's unused balance forward when the pool is set
   * to carry-forward. Idempotent — the unique (scope, ownerId, periodLabel) makes
   * re-running a no-op — and lazy: a pool viewed or logged against already had its
   * row created, so this only backfills quiet pools.
   */
  async rollForwardLedgers() {
    const label = this.periodLabel();
    let created = 0;

    const companies = await this.prisma.customerCompany.findMany({
      where: {
        contractScope: 'CUSTOMER', clientType: 'AMC', contractHoursPeriod: 'MONTHLY',
        contractHoursUnlimited: false, contractHours: { not: null },
      },
      select: { id: true, clientId: true, contractHours: true, contractCarryForward: true },
    });
    for (const c of companies) {
      const exists = await this.prisma.supportHoursLedger.findUnique({
        where: { scope_ownerId_periodLabel: { scope: 'CONTRACT', ownerId: c.id, periodLabel: label } },
      });
      if (exists) continue;
      await this.ledgerRowFor('CONTRACT', c.id, c.clientId, c.contractHours!, c.contractCarryForward);
      created++;
    }

    const cps = await this.prisma.customerCompanyProduct.findMany({
      where: { customerCompany: { contractScope: 'PRODUCT', clientType: 'AMC' }, amcHoursPeriod: 'MONTHLY' },
      select: {
        id: true, amcType: true, amcCarryForward: true, customerCompanyId: true, productId: true,
        paidAmcHours: true, paidAmcHoursUnlimited: true, freeAmcHours: true, freeAmcHoursUnlimited: true,
        customerCompany: { select: { clientId: true } },
      },
    });
    for (const cp of cps) {
      const paid = cp.amcType === 'PAID';
      const unlimited = paid ? cp.paidAmcHoursUnlimited : cp.freeAmcHoursUnlimited;
      const hours = paid ? cp.paidAmcHours : cp.freeAmcHours;
      if (unlimited || hours == null) continue;
      const exists = await this.prisma.supportHoursLedger.findUnique({
        where: { scope_ownerId_periodLabel: { scope: 'PRODUCT', ownerId: cp.id, periodLabel: label } },
      });
      if (exists) continue;
      await this.ledgerRowFor('PRODUCT', cp.id, cp.customerCompany.clientId, hours, cp.amcCarryForward);
      created++;
    }
    return { created };
  }

  // ---- expiry sweep (called by the timer) ------------------------------------

  /**
   * Email + notify the client 90, 60 and 30 days before their coverage ends
   * (`EXPIRY_REMINDER_DAYS`), and terminate service (block new tickets) once it
   * has fully lapsed. `expiryReminderDays` / `contractExpiryReminderDays` record
   * the last reminder sent, so each goes out once per end date; both are cleared
   * when that date changes or is renewed.
   */
  async runExpirySweep() {
    // Per-product coverage only governs customers on PRODUCT scope. Switching a
    // customer to a shared contract leaves their old per-product amcEnd dates in
    // place (deliberately, so switching back keeps the terms) — without this
    // filter those stale dates would keep expiring products and firing alerts for
    // coverage the customer no longer runs on.
    const active = await this.prisma.customerCompanyProduct.findMany({
      where: {
        status: 'ACTIVE',
        amcEnd: { not: null },
        customerCompany: { contractScope: 'PRODUCT', clientType: 'AMC' },
      },
      include: { product: true, customerCompany: { select: { id: true, name: true, clientId: true, contactEmail: true } } },
    });
    const now = Date.now();
    for (const cp of active) {
      if (!cp.amcEnd) continue;
      const lapsed = cp.amcEnd.getTime() <= now;
      const left = daysLeft(cp.amcEnd);

      if (lapsed) {
        await this.prisma.customerCompanyProduct.update({ where: { id: cp.id }, data: { status: 'EXPIRED' } });
        await this.fireCoverageAlert(cp, 'expired');
        continue;
      }
      const due = reminderDue(left, cp.expiryReminderDays);
      if (due) {
        await this.prisma.customerCompanyProduct.update({
          where: { id: cp.id }, data: { expiryAlertSentAt: new Date(), expiryReminderDays: due },
        });
        await this.fireCoverageAlert(cp, 'expiring', left);
      }
    }

    // Shared customer contracts: the same 90 / 60 / 30-day reminders. Their own
    // markers — the hours-low alert's `contractAlertSentAt` must not suppress them.
    // Only contracts still running and inside the widest window are read.
    const widest = Math.max(...EXPIRY_REMINDER_DAYS);
    const contracts = await this.prisma.customerCompany.findMany({
      where: {
        contractScope: 'CUSTOMER', clientType: 'AMC',
        contractEnd: { gt: new Date(now), lte: new Date(now + widest * DAY) },
      },
      select: {
        id: true, name: true, clientId: true, contractStart: true, contractEnd: true, contactEmail: true,
        contractCoverageType: true, contractExpiryReminderDays: true,
      },
    });
    let reminded = 0;
    for (const c of contracts) {
      if (!c.contractEnd) continue;
      const left = daysLeft(c.contractEnd);
      const due = reminderDue(left, c.contractExpiryReminderDays);
      if (!due) continue;
      reminded++;
      await this.prisma.customerCompany.update({
        where: { id: c.id }, data: { contractExpiryAlertSentAt: new Date(), contractExpiryReminderDays: due },
      });
      const cover = c.contractCoverageType === 'WARRANTY' ? 'warranty' : 'support contract';
      const title = `Your ${cover} ends in ${Math.max(left, 0)} day(s)`;
      const body = `Your ${cover} ends on ${c.contractEnd.toDateString()}. Renew to keep service running.`;
      await this.notifyCompanyAdmins(c.id, c.clientId, { type: 'CONTRACT', title, body });
      // The per-product path emails the client; the shared contract must too, or
      // a customer on one pooled contract only ever gets the in-app bell.
      await this.emailCompany(c, title, body, 'expiring');
      await this.alertProvider(c.clientId, {
        type: 'CONTRACT',
        title: `${c.name}: ${cover} ends in ${Math.max(left, 0)} day(s)`,
        body: `${c.name}'s ${cover} ends on ${c.contractEnd.toDateString()}. Follow up on the renewal.`,
        link: `/admin/clients/${c.id}`,
      }, 'expiring');
    }

    // Shared contracts that have run out: one "has ended" notice, to the client
    // and the provider, as per-product coverage already gets. Recorded as
    // reminder 0 on the same marker, so it goes once per end date and a new date
    // or a renewal re-arms it. Only contracts ended within the last 30 days — a
    // deploy must not announce contracts that lapsed long ago. Unlike a lapsed
    // product nothing is switched off here, so the wording promises no pause.
    const ended = await this.prisma.customerCompany.findMany({
      where: {
        contractScope: 'CUSTOMER', clientType: 'AMC',
        contractEnd: { lte: new Date(now), gt: new Date(now - ENDED_NOTICE_WINDOW_DAYS * DAY) },
        OR: [{ contractExpiryReminderDays: null }, { contractExpiryReminderDays: { not: 0 } }],
      },
      select: { id: true, name: true, clientId: true, contractEnd: true, contactEmail: true, contractCoverageType: true },
    });
    for (const c of ended) {
      if (!c.contractEnd) continue;
      reminded++;
      await this.prisma.customerCompany.update({
        where: { id: c.id }, data: { contractExpiryAlertSentAt: new Date(), contractExpiryReminderDays: 0 },
      });
      const cover = c.contractCoverageType === 'WARRANTY' ? 'warranty' : 'support contract';
      const endedOn = c.contractEnd.toDateString();
      const title = `Your ${cover} has ended`;
      const body = `Your ${cover} ended on ${endedOn}. Renew to continue your cover.`;
      await this.notifyCompanyAdmins(c.id, c.clientId, { type: 'CONTRACT', title, body });
      await this.emailCompany(c, title, body, 'expired');
      await this.alertProvider(c.clientId, {
        type: 'CONTRACT',
        title: `${c.name}: ${cover} has ended`,
        body: `${c.name}'s ${cover} ended on ${endedOn}. Follow up on the renewal.`,
        link: `/admin/clients/${c.id}`,
      }, 'expired');
    }
    return { scanned: active.length, contracts: reminded };
  }

  private async fireCoverageAlert(
    cp: CustomerCompanyProduct & { product?: { name: string } | null; customerCompany?: { id: string; name: string; clientId: string; contactEmail: string | null } | null },
    phase: 'expiring' | 'expired',
    daysRemaining?: number,
  ) {
    const company = cp.customerCompany;
    if (!company) return;
    const name = cp.product?.name ?? 'your product';
    const cover = cp.amcType === 'FREE' ? 'Warranty' : 'AMC';   // FREE = under warranty
    const endsOn = cp.amcEnd ? cp.amcEnd.toDateString() : null;
    const left = Math.max(daysRemaining ?? 0, 0);
    const subject = phase === 'expired'
      ? `${cover} ended for ${name}`
      : `${cover} for ${name} ends in ${left} day(s)`;
    const body = phase === 'expired'
      ? (cp.amcType === 'FREE'
          ? `The warranty for ${name} has ended — start a paid AMC to keep service running.`
          : `The AMC for ${name} has ended and service is now paused. Renew to continue.`)
      : (cp.amcType === 'FREE'
          ? `The warranty for ${name} ends${endsOn ? ` on ${endsOn}` : ' soon'} — after it, a paid AMC begins.`
          : `The AMC for ${name} ends${endsOn ? ` on ${endsOn}` : ' soon'}. Renew to keep service running.`);

    await this.notifyCompanyAdmins(company.id, company.clientId, { type: 'PRODUCT_AMC', title: subject, body });
    await this.emailCompany(company, subject, body, phase);

    // The provider is told too — they are the ones who chase the renewal. Worded
    // for them (it names the client) and linked to that product's screen.
    const coverLower = cp.amcType === 'FREE' ? 'warranty' : 'AMC'; // mid-sentence: "warranty", but AMC stays a capitalised acronym
    await this.alertProvider(company.clientId, {
      type: 'PRODUCT_AMC',
      title: phase === 'expired'
        ? `${company.name}: ${coverLower} for ${name} has ended`
        : `${company.name}: ${coverLower} for ${name} ends in ${left} day(s)`,
      body: phase === 'expired'
        ? `${company.name}'s ${coverLower} for ${name} has ended${cp.amcType === 'FREE' ? '' : ' and their service is paused'}. Follow up on the renewal.`
        : `${company.name}'s ${coverLower} for ${name} ends${endsOn ? ` on ${endsOn}` : ' soon'}. Follow up on the renewal.`,
      link: `/admin/clients/${company.id}/products/${cp.id}`,
    }, phase);
  }

  /**
   * Coverage reminders for the provider's own side: every active tenant Admin
   * gets the in-app notification (linked to the client's screen) and one email
   * addressed to the admins alone — a client's address never shares a `To:` with
   * the provider's. Best-effort, like the client email: an alert that can't be
   * sent must never break the sweep.
   */
  private async alertProvider(
    clientId: string,
    n: { type: string; title: string; body: string; link: string },
    phase: 'expiring' | 'expired',
  ) {
    const admins = await this.prisma.user.findMany({
      where: { clientId, isActive: true, customerCompanyId: null, userRoles: { some: { role: { name: 'Admin' } } } },
      select: { id: true, email: true },
    });
    if (!admins.length) return;
    await this.notifications.notifyMany(admins.map((a) => a.id), { clientId, ...n });
    const to = [...new Set(admins.map((a) => a.email).filter(Boolean))].join(', ');
    if (!to || !(await this.mailer.isConfigured(clientId))) return;
    const { subject, html, text } = await this.emailTemplates.render(clientId, 'COVERAGE_REMINDER_PROVIDER', 'TENANT_ADMINS', {
      variant: phase, vars: { title: n.title, summary: n.body }, linkUrl: portalLink(n.link), orgName: await this.orgName(clientId),
    });
    try {
      await this.mailer.sendMail({ to, subject, html, text }, clientId);
    } catch { /* best-effort */ }
  }

  /**
   * Best-effort branded email to the client's contact address. Silent when the
   * company has no contact email or the tenant has no SMTP — an alert that can't
   * be sent must never break the sweep.
   */
  private async emailCompany(
    company: { name: string; clientId: string; contactEmail: string | null },
    subject: string,
    body: string,
    phase: 'expiring' | 'expired',
  ) {
    if (!company.contactEmail) return;
    if (!(await this.mailer.isConfigured(company.clientId))) return;
    const mail = await this.emailTemplates.render(company.clientId, 'COVERAGE_REMINDER_CLIENT', 'CLIENT_CONTACT', {
      variant: phase, vars: { title: subject, summary: body }, greetName: company.name,
      linkUrl: portalLink('/my-products'), orgName: await this.orgName(company.clientId),
    });
    try {
      await this.mailer.sendMail(
        { to: company.contactEmail, ...mail },
        company.clientId,
      );
    } catch { /* best-effort */ }
  }

  private async notifyCompanyAdmins(companyId: string, clientId: string, n: { type: string; title: string; body: string }) {
    const admins = await this.prisma.user.findMany({
      where: { clientId, isActive: true, customerCompanyId: companyId, userRoles: { some: { role: { name: 'CustomerAdmin' } } } },
      select: { id: true },
    });
    await this.notifications.notifyMany(admins.map((a) => a.id), { clientId, ...n });
  }
}

/**
 * A Deployment model cell, read the way people write it: any case, spacing or
 * hyphens ("Public cloud", "PUBLIC_CLOUD"), and on-premises however spelt
 * ("On premise", "On premsis", "On-Prem"), and ECC. Blank = none given.
 */
function importDeploymentModel(v: unknown, labels: Record<string, string>): (typeof DEPLOYMENT_MODELS)[number] | undefined {
  const text = asText(v);
  if (!text) return undefined;
  const k = text.toLowerCase().replace(/[^a-z]/g, '');
  if (k === 'privatecloud') return 'PRIVATE_CLOUD';
  if (k === 'publiccloud') return 'PUBLIC_CLOUD';
  if (k.startsWith('onprem')) return 'ON_PREMISES';
  if (k === 'ecc') return 'ECC';
  throw new BadRequestException(`Deployment model: "${text}" is not one of ${DEPLOYMENT_MODELS.map((m) => labels[m]).join(', ')}`);
}
