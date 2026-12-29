import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationRulesService } from '../notification-rules/notification-rules.service';
import { MailerService } from '../mail/mailer.service';
import type { LeaveNotificationEvent } from '../notification-rules/notification-vocab';
import { planDelivery, recipientsInOrder, rolesNamed, splitOneEmail, type Delivery, type NotifyPerson, type PersonRole } from '../tickets/ticket-notify';
import { ONE_EMAIL_RECIPIENT } from '../email-templates/one-email-defaults';
import { portalLink, renderLetter } from '../lib/letter-email';
import { EmailTemplatesService } from '../email-templates/email-templates.service';
import type { EmailTemplateContent } from '../email-templates/email-template-types';
import { formatTenantDate } from '../tickets/ticket-email';
import { DAY_PART_LABELS, KIND_LABELS, STATUS_LABELS } from './leave-meta';

export interface LeaveEventContext {
  /** The person acting — never told of their own action. */
  actorId: string;
  actorName: string;
  /** Whoever may approve the request (its manager line, else the Admins). */
  approverIds: string[];
  bellTitle: string;
  /** The bell for everyone but the employee, when `bellTitle` speaks to the employee ("Your leave …"). */
  othersTitle?: string;
  note?: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const nameOf = (p: { name?: string | null; username?: string | null }) => p.name?.trim() || p.username || null;
const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

/**
 * Leave & Permission notices (client request). Who hears of each event, and
 * whether by email, bell or both, is the tenant's Email Configuration matrix;
 * the wording is the tenant's email templates. One event serves leave and
 * permission alike. Queued so the screen never waits on SMTP; never throws.
 */
@Injectable()
export class LeaveNotifyService {
  private readonly logger = new Logger('LeaveNotify');
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private prisma: PrismaService,
    private rules: NotificationRulesService,
    private notifications: NotificationsService,
    private mailer: MailerService,
    private templates: EmailTemplatesService,
  ) {}

  fire(clientId: string, event: LeaveNotificationEvent, requestId: string, ctx: LeaveEventContext) {
    this.queue = this.queue
      .then(() => this.send(clientId, event, requestId, ctx))
      .catch((err) => this.logger.error(`Failed ${event} for ${requestId}`, err instanceof Error ? err.stack : String(err)));
  }

  /** For tests: wait until every queued notice has gone. */
  flush() {
    return this.queue;
  }

  private async send(clientId: string, event: LeaveNotificationEvent, requestId: string, ctx: LeaveEventContext) {
    const r = await this.prisma.leaveRequest.findUnique({ where: { id: requestId } });
    if (!r) return;
    const rows = await this.rules.forEvent(clientId, event);
    if (!rows.length) return;

    const org = await this.prisma.client.findUnique({
      where: { id: clientId },
      select: { name: true, dateFormat: true, timeFormat: true, timeZone: true },
    });
    const pick = { id: true, username: true, name: true, email: true, employeeId: true } as const;
    const users = (ids: string[]) =>
      ids.length
        ? this.prisma.user.findMany({ where: { id: { in: ids }, clientId, isActive: true, customerCompanyId: null }, select: pick })
        : Promise.resolve([]);
    const employee = await this.prisma.user.findUnique({ where: { id: r.userId }, select: pick });

    const people: Partial<Record<PersonRole, NotifyPerson[]>> = {};
    for (const role of rolesNamed(rows)) {
      if (role === 'LEAVE_APPROVER') people[role] = await users(ctx.approverIds);
      else if (role === 'LEAVE_EMPLOYEE') people[role] = await users([r.userId]);
      else if (role === 'TENANT_ADMINS') {
        people[role] = await this.prisma.user.findMany({
          where: { clientId, isActive: true, customerCompanyId: null, userRoles: { some: { role: { name: 'Admin' } } } },
          select: pick,
        });
      } else people[role] = []; // ticket, CR and bug roles name nobody on a leave request
    }
    const { deliveries } = planDelivery(rows, people, (p) => !!p.id && p.id === ctx.actorId);
    const link = `/leave/${r.id}`;
    const kind = KIND_LABELS[r.kind] ?? r.kind;
    const employeeName = employee ? nameOf(employee) : null;

    for (const d of deliveries) {
      if (!d.bell || !d.person.id) continue;
      const title = d.role !== 'LEAVE_EMPLOYEE' && d.person.id !== r.userId && ctx.othersTitle ? ctx.othersTitle : ctx.bellTitle;
      await this.notifications.notify({ clientId, userId: d.person.id, type: event, title, body: ctx.note || r.requestNumber, link });
    }

    const mails = deliveries.filter((d) => d.email && !!d.person.email && EMAIL_RE.test(d.person.email.trim()));
    if (!mails.length) return;
    if (!(await this.mailer.isConfigured(clientId))) {
      this.logger.warn(`SMTP not configured — ${event} for ${r.requestNumber} not emailed`);
      return;
    }

    // Stored dates are plain YYYY-MM-DD days — read on UTC so no zone shifts them.
    const day = (d: string) => formatTenantDate(`${d}T00:00:00Z`, org?.dateFormat, 'UTC') ?? d;
    const dates = r.toDate && r.toDate !== r.fromDate ? `${day(r.fromDate)} to ${day(r.toDate)}` : day(r.fromDate);
    const decider = r.decidedById
      ? await this.prisma.user.findUnique({ where: { id: r.decidedById }, select: { name: true, username: true } })
      : null;
    const vars = {
      requestNumber: r.requestNumber, kind, employee: employeeName, dates, by: ctx.actorName, note: ctx.note ?? null,
    };
    const facts: Record<string, string | null | undefined> = {
      requestNumber: r.requestNumber,
      employee: employeeName,
      employeeId: employee?.employeeId ?? null,
      kind,
      leaveType: r.kind === 'LEAVE' ? r.leaveType : null,
      dates,
      dayPart: r.kind === 'LEAVE' ? DAY_PART_LABELS[r.dayPart] ?? r.dayPart : null,
      time: r.kind === 'PERMISSION' && r.startTime && r.endTime ? `${r.startTime} to ${r.endTime}` : null,
      duration: r.kind === 'LEAVE' ? `${r.days} day${r.days === 1 ? '' : 's'}` : `${hours(r.minutes)} hour${hours(r.minutes) === 1 ? '' : 's'}`,
      reason: r.reason,
      status: STATUS_LABELS[r.status] ?? r.status,
      decidedBy: r.status === 'PENDING' ? null : decider ? nameOf(decider) : null,
      decisionNote: r.status === 'PENDING' ? null : r.decisionNote,
    };
    // A starred event (client request): one email — the starred recipient in To, the rest on CC.
    const one = splitOneEmail(mails, await this.rules.mainFor(clientId, event, rows), recipientsInOrder(rows), null);
    if (one) {
      await this.sendOne(clientId, event, one.to, one.cc, async (greetName) => {
        const c = this.templates.compose(await this.templates.effective(clientId, event, ONE_EMAIL_RECIPIENT, ''), vars, facts);
        const { html, text } = renderLetter({
          greetName, fallbackGreeting: 'All',
          intro: c.intro, table: c.table, sections: c.sections, outro: c.outro, thanks: c.thanks, signOff: c.signOff,
          link: c.linkLabel ? { label: c.linkLabel, url: portalLink(link) } : undefined,
          orgName: org?.name,
        });
        return { subject: c.subject || `[${ctx.bellTitle}] - ${r.requestNumber}`, html, text };
      }, r.requestNumber);
      return;
    }

    const cache = new Map<string, EmailTemplateContent>();
    const seen = new Set<string>();
    for (const d of mails) {
      const to = d.person.email!.trim();
      if (seen.has(to.toLowerCase())) continue;
      seen.add(to.toLowerCase());
      try {
        if (!cache.has(d.role)) cache.set(d.role, await this.templates.effective(clientId, event, d.role, ''));
        const c = this.templates.compose(cache.get(d.role)!, vars, facts);
        const { html, text } = renderLetter({
          greetName: nameOf(d.person),
          intro: c.intro, table: c.table, sections: c.sections, outro: c.outro, thanks: c.thanks, signOff: c.signOff,
          link: c.linkLabel ? { label: c.linkLabel, url: portalLink(link) } : undefined,
          orgName: org?.name,
        });
        await this.mailer.sendMail({ to, subject: c.subject || `[${ctx.bellTitle}] - ${r.requestNumber}`, html, text }, clientId);
      } catch (err) {
        this.logger.error(`Failed to email ${event} for ${r.requestNumber}`, err instanceof Error ? err.stack : String(err));
      }
    }
  }

  /** The one email: `to` in To, `cc` on CC, greeted by name when it is to one person. */
  private async sendOne(
    clientId: string, event: string, to: Delivery[], cc: Delivery[],
    write: (greetName: string | null) => Promise<{ subject: string; html: string; text: string }>, ref: string,
  ) {
    const addresses = (ds: Delivery[]) => [...new Map(ds.map((d) => [d.person.email!.trim().toLowerCase(), d.person.email!.trim()])).values()];
    const toList = addresses(to);
    const lower = new Set(toList.map((a) => a.toLowerCase()));
    const ccList = addresses(cc).filter((a) => !lower.has(a.toLowerCase()));
    try {
      const mail = await write(to.length === 1 ? nameOf(to[0].person) : null);
      await this.mailer.sendMail({ to: toList.join(', '), ...(ccList.length ? { cc: ccList.join(', ') } : {}), ...mail }, clientId);
    } catch (err) {
      this.logger.error(`Failed to email ${event} for ${ref}`, err instanceof Error ? err.stack : String(err));
    }
  }
}
