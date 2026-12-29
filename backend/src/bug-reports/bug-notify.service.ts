import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationRulesService } from '../notification-rules/notification-rules.service';
import { MailerService } from '../mail/mailer.service';
import type { BugNotificationEvent } from '../notification-rules/notification-vocab';
import { planDelivery, recipientsInOrder, rolesNamed, splitOneEmail, type Delivery, type NotifyPerson, type PersonRole } from '../tickets/ticket-notify';
import { ONE_EMAIL_RECIPIENT } from '../email-templates/one-email-defaults';
import { portalLink, renderLetter } from '../lib/letter-email';
import { EmailTemplatesService } from '../email-templates/email-templates.service';
import type { EmailTemplateContent } from '../email-templates/email-template-types';
import { formatTenantStamp } from '../tickets/ticket-email';
import { BUG_SEVERITY_LABEL, BUG_STATUS_LABEL } from './bug-status';

export interface BugEventContext {
  /** The person acting — never told of their own action. */
  actorId?: string | null;
  /** Values for the email template's `{{placeholders}}` (by, reason, comment). */
  vars?: Record<string, string | null | undefined>;
  bellTitle: string;
  /** Which wording, when the event has several (BUG_CLOSED: reporter | auto). */
  variant?: string;
  /** People already emailed by the action itself (an Email reply's recipient) — bell only. */
  noEmailTo?: string[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const nameOf = (p: { name?: string | null; username?: string | null }) => p.name?.trim() || p.username || null;

/**
 * Ticketing Bug Reporting notices (client request). Who hears of each event,
 * and whether by email, bell or both, is the tenant's Email Configuration
 * matrix — nothing here names a recipient; the wording is the tenant's email
 * templates. Queued so the screen never waits on SMTP; never throws into the caller.
 */
@Injectable()
export class BugNotifyService {
  private readonly logger = new Logger('BugNotify');
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private prisma: PrismaService,
    private rules: NotificationRulesService,
    private notifications: NotificationsService,
    private mailer: MailerService,
    private templates: EmailTemplatesService,
  ) {}

  fire(clientId: string, event: BugNotificationEvent, bugId: string, ctx: BugEventContext) {
    this.queue = this.queue
      .then(() => this.send(clientId, event, bugId, ctx))
      .catch((err) => this.logger.error(`Failed ${event} for ${bugId}`, err instanceof Error ? err.stack : String(err)));
  }

  /** For tests: wait until every queued notice has gone. */
  flush() {
    return this.queue;
  }

  private async send(clientId: string, event: BugNotificationEvent, bugId: string, ctx: BugEventContext) {
    const bug = await this.prisma.bugReport.findUnique({ where: { id: bugId } });
    if (!bug) return;
    const rows = await this.rules.forEvent(clientId, event);
    if (!rows.length) return;

    const org = await this.prisma.client.findUnique({
      where: { id: clientId },
      select: { name: true, developerUserId: true, dateFormat: true, timeFormat: true, timeZone: true },
    });
    const people: Partial<Record<PersonRole, NotifyPerson[]>> = {};
    for (const role of rolesNamed(rows)) people[role] = await this.peopleFor(clientId, role, bug.reportedById, org?.developerUserId ?? null);
    const { deliveries } = planDelivery(rows, people, (p) => !!p.id && p.id === ctx.actorId);
    for (const d of deliveries) if (d.person.id && ctx.noEmailTo?.includes(d.person.id)) d.email = false;
    const link = `/bug-reports/${bug.id}`;
    const label = `${bug.bugNumber} — ${bug.subject}`;

    for (const d of deliveries) {
      if (!d.bell || !d.person.id) continue;
      await this.notifications.notify({ clientId, userId: d.person.id, type: event, title: ctx.bellTitle, body: label, link });
    }

    const mails = deliveries.filter((d) => d.email && !!d.person.email && EMAIL_RE.test(d.person.email.trim()));
    if (!mails.length) return;
    if (!(await this.mailer.isConfigured(clientId))) {
      this.logger.warn(`SMTP not configured — ${event} for ${bug.bugNumber} not emailed`);
      return;
    }

    const developer = org?.developerUserId
      ? await this.prisma.user.findUnique({ where: { id: org.developerUserId }, select: { name: true, username: true } })
      : null;
    const vars = { bugNumber: bug.bugNumber, subject: bug.subject, reportedBy: bug.reportedByName, ...ctx.vars };
    const facts: Record<string, string | null | undefined> = {
      bugNumber: bug.bugNumber,
      subject: bug.subject,
      screen: bug.screen,
      severity: BUG_SEVERITY_LABEL[bug.severity] ?? bug.severity,
      status: BUG_STATUS_LABEL[bug.status] ?? bug.status,
      reportedBy: bug.reportedByName,
      reportedOn: formatTenantStamp(bug.createdAt, org),
      developer: developer ? nameOf(developer) : null,
      description: bug.description,
      // The fix notes only while they describe the current fix — not on a reopened bug.
      resolution: bug.status === 'FIXED' || bug.status === 'CLOSED' ? bug.resolution : null,
    };
    // A starred event (client request): one email — the starred recipient in To, the rest on CC.
    const one = splitOneEmail(mails, await this.rules.mainFor(clientId, event, rows), recipientsInOrder(rows), null);
    if (one) {
      const addresses = (ds: Delivery[]) => [...new Map(ds.map((d) => [d.person.email!.trim().toLowerCase(), d.person.email!.trim()])).values()];
      const to = addresses(one.to);
      const lower = new Set(to.map((a) => a.toLowerCase()));
      const cc = addresses(one.cc).filter((a) => !lower.has(a.toLowerCase()));
      try {
        const c = this.templates.compose(await this.templates.effective(clientId, event, ONE_EMAIL_RECIPIENT, ctx.variant ?? ''), vars, facts);
        const { html, text } = renderLetter({
          greetName: one.to.length === 1 ? nameOf(one.to[0].person) : null, fallbackGreeting: 'All',
          intro: c.intro, table: c.table, sections: c.sections, outro: c.outro, thanks: c.thanks, signOff: c.signOff,
          link: c.linkLabel ? { label: c.linkLabel, url: portalLink(link) } : undefined,
          orgName: org?.name,
        });
        await this.mailer.sendMail({
          to: to.join(', '), ...(cc.length ? { cc: cc.join(', ') } : {}),
          subject: c.subject || `[${ctx.bellTitle}] - ${bug.bugNumber}`, html, text,
        }, clientId);
      } catch (err) {
        this.logger.error(`Failed to email ${event} for ${bug.bugNumber}`, err instanceof Error ? err.stack : String(err));
      }
      return;
    }

    const cache = new Map<string, EmailTemplateContent>();
    const seen = new Set<string>();
    for (const d of mails) {
      const to = d.person.email!.trim();
      if (seen.has(to.toLowerCase())) continue;
      seen.add(to.toLowerCase());
      try {
        if (!cache.has(d.role)) cache.set(d.role, await this.templates.effective(clientId, event, d.role, ctx.variant ?? ''));
        const c = this.templates.compose(cache.get(d.role)!, vars, facts);
        const { html, text } = renderLetter({
          greetName: nameOf(d.person),
          intro: c.intro, table: c.table, sections: c.sections, outro: c.outro, thanks: c.thanks, signOff: c.signOff,
          link: c.linkLabel ? { label: c.linkLabel, url: portalLink(link) } : undefined,
          orgName: org?.name,
        });
        await this.mailer.sendMail({ to, subject: c.subject || `[${ctx.bellTitle}] - ${bug.bugNumber}`, html, text }, clientId);
      } catch (err) {
        this.logger.error(`Failed to email ${event} for ${bug.bugNumber}`, err instanceof Error ? err.stack : String(err));
      }
    }
  }

  private async peopleFor(clientId: string, role: PersonRole, reporterId: string, developerId: string | null): Promise<NotifyPerson[]> {
    const pick = { id: true, username: true, name: true, email: true } as const;
    const one = (id: string | null) =>
      id ? this.prisma.user.findMany({ where: { id, clientId, isActive: true, customerCompanyId: null }, select: pick }) : Promise.resolve([]);
    switch (role) {
      case 'DEVELOPER':
        return one(developerId);
      case 'BUG_REPORTER':
        return one(reporterId);
      case 'TENANT_ADMINS':
        return this.prisma.user.findMany({
          where: { clientId, isActive: true, customerCompanyId: null, userRoles: { some: { role: { name: 'Admin' } } } },
          select: pick,
        });
      default:
        return []; // ticket and change request roles name nobody on a bug
    }
  }
}
