import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationRulesService } from '../notification-rules/notification-rules.service';
import { MailerService } from '../mail/mailer.service';
import type { CrNotificationEvent } from '../notification-rules/notification-vocab';
import {
  planDelivery, recipientsInOrder, rolesNamed, splitOneEmail, type Audience, type Delivery, type NotifyPerson, type PersonRole,
} from '../tickets/ticket-notify';
import { ONE_EMAIL_RECIPIENT } from '../email-templates/one-email-defaults';
import { portalLink, renderLetter } from '../lib/letter-email';
import { EmailTemplatesService } from '../email-templates/email-templates.service';
import type { EmailTemplateContent } from '../email-templates/email-template-types';
import { CAB_STAGE } from './change-stage';
import { formatTenantDate } from '../tickets/ticket-email';

export interface CrEventContext {
  /** The person acting — never told of their own action. */
  actorId?: string | null;
  /** People a role names that only the call site knows (a task's assignee). */
  people?: Partial<Record<PersonRole, NotifyPerson[]>>;
  /**
   * Values for the email template's `{{placeholders}}` (comment, reason,
   * taskTitle…). The words themselves are the tenant's email templates
   * (client request) — nothing here writes an email.
   */
  vars?: Record<string, string | null | undefined>;
  bellTitle: string;
  /**
   * A money notice — the charge or the commercial amount (client request).
   * Only Admins and the customer's side hear of it, whatever the Email
   * Configuration rows name: never the functional agent or other staff.
   */
  money?: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const nameOf = (p: NotifyPerson) => p.name?.trim() || p.username || null;

/**
 * Change Request notices. Who hears of each event, and whether by email, bell
 * or both, is the tenant's Email Configuration matrix (client request: nothing
 * here names a recipient) — the same rows and delivery planning the ticket
 * events use. Sends are queued so the screen never waits on SMTP, and nothing
 * here ever throws into the caller.
 */
@Injectable()
export class CrNotifyService {
  private readonly logger = new Logger('CrNotify');
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private prisma: PrismaService,
    private rules: NotificationRulesService,
    private notifications: NotificationsService,
    private mailer: MailerService,
    private templates: EmailTemplatesService,
  ) {}

  fire(clientId: string, event: CrNotificationEvent, crId: string, ctx: CrEventContext) {
    this.queue = this.queue
      .then(() => this.send(clientId, event, crId, ctx))
      .catch((err) => this.logger.error(`Failed ${event} for ${crId}`, err instanceof Error ? err.stack : String(err)));
  }

  /** For tests: wait until every queued notice has gone. */
  flush() {
    return this.queue;
  }

  private async send(clientId: string, event: CrNotificationEvent, crId: string, ctx: CrEventContext) {
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: crId },
      select: {
        id: true, crNumber: true, title: true, customer: true, customerCompanyId: true, stage: true,
        billing: true, functionalAgentUserId: true, functionalAgentName: true, fsdAgentUserId: true, fsdAgentName: true, commercialAmount: true, agreedDeliveryDate: true, createdBy: true,
        description: true, productName: true, moduleName: true,
      },
    });
    if (!cr) return;
    const rows = await this.rules.forEvent(clientId, event);
    if (!rows.length) return;

    const people: Partial<Record<PersonRole, NotifyPerson[]>> = {};
    for (const role of rolesNamed(rows)) people[role] = ctx.people?.[role] ?? (await this.peopleFor(clientId, role, cr));
    // Money notices: drop every non-Admin member of staff, in any role.
    if (ctx.money) {
      const ids = [...new Set(Object.values(people).flat().map((p) => p?.id).filter((id): id is string => !!id))];
      const allowed = new Set(
        (await this.prisma.user.findMany({
          where: {
            id: { in: ids },
            OR: [{ customerCompanyId: { not: null } }, { userRoles: { some: { role: { name: 'Admin' } } } }],
          },
          select: { id: true },
        })).map((u) => u.id),
      );
      for (const role of Object.keys(people) as PersonRole[]) {
        people[role] = people[role]!.filter((p) => !p.id || allowed.has(p.id));
      }
    }
    const { deliveries, helpdesk } = planDelivery(rows, people, (p) => !!p.id && p.id === ctx.actorId);
    const label = `${cr.crNumber} — ${cr.title}`;
    const pathFor = (a: Audience) => (a === 'client' ? `/my-change-requests/${cr.id}` : `/change-requests/${cr.id}`);

    for (const d of deliveries) {
      if (!d.bell || !d.person.id) continue;
      await this.notifications.notify({
        clientId, userId: d.person.id, type: event, title: ctx.bellTitle, body: label, link: pathFor(d.audience),
      });
    }

    const mails = deliveries.filter((d) => d.email && !!d.person.email && EMAIL_RE.test(d.person.email.trim()));
    const org = await this.prisma.client.findUnique({
      where: { id: clientId }, select: { name: true, currency: true, helpdeskEmail: true, dateFormat: true, timeZone: true },
    });
    const helpdeskTo = helpdesk && org?.helpdeskEmail && EMAIL_RE.test(org.helpdeskEmail.trim()) ? org.helpdeskEmail.trim() : null;
    if (!mails.length && !helpdeskTo) return;
    if (!(await this.mailer.isConfigured(clientId))) {
      this.logger.warn(`SMTP not configured — ${event} for ${cr.crNumber} not emailed`);
      return;
    }

    const amount = cr.commercialAmount != null ? `${org?.currency ?? ''} ${Number(cr.commercialAmount).toFixed(2)}`.trim() : null;
    const vars = { crNumber: cr.crNumber, crTitle: cr.title, customer: cr.customer, description: cr.description, ...ctx.vars };
    const cache = new Map<string, EmailTemplateContent>();
    const templateFor = async (recipient: string) => {
      if (!cache.has(recipient)) cache.set(recipient, await this.templates.effective(clientId, event, recipient));
      return cache.get(recipient)!;
    };
    const letter = async (
      audience: Audience, role: PersonRole | null, greet: string | null,
      one?: { privileged: boolean; fallbackGreeting: string },
    ) => {
      // What the change costs goes to the customer and the Admins only, and the
      // CAB stage is the Admins' (other staff read Planning) — whatever a template asks for.
      // On the one email, only when everyone on it may see them.
      const privileged = one ? one.privileged : audience === 'client' || role === 'TENANT_ADMINS';
      const showAmount = !!amount && privileged;
      const facts: Record<string, string | null | undefined> = {
        crNumber: cr.crNumber,
        title: cr.title,
        customer: cr.customer,
        stage: cr.stage === CAB_STAGE && !privileged ? 'Planning' : cr.stage,
        type: cr.billing === 'COMMERCIAL' ? 'Commercial' : cr.billing === 'FREE' ? 'Free' : null,
        functionalAgent: cr.functionalAgentName,
        fsdAgent: cr.fsdAgentName,
        amount: showAmount ? amount : null,
        deliveryDate: showAmount ? formatTenantDate(cr.agreedDeliveryDate, org?.dateFormat, org?.timeZone) : null,
        product: cr.productName,
        module: cr.moduleName,
      };
      const c = this.templates.compose(await templateFor(one ? ONE_EMAIL_RECIPIENT : role ?? 'HELPDESK_EMAIL'), vars, facts);
      const { html, text } = renderLetter({
        greetName: greet,
        fallbackGreeting: one?.fallbackGreeting,
        intro: c.intro, table: c.table, sections: c.sections, outro: c.outro, thanks: c.thanks, signOff: c.signOff,
        link: c.linkLabel ? { label: c.linkLabel, url: portalLink(pathFor(audience)) } : undefined,
        orgName: org?.name,
      });
      return { subject: c.subject || `[${ctx.bellTitle}] - ${cr.crNumber}`, html, text };
    };

    // A starred event (client request): one email — the starred recipient in To, the rest on CC.
    const one = splitOneEmail(mails, await this.rules.mainFor(clientId, event, rows), recipientsInOrder(rows), helpdeskTo);
    if (one) {
      const addresses = (ds: Delivery[]) => [...new Map(ds.map((d) => [d.person.email!.trim().toLowerCase(), d.person.email!.trim()])).values()];
      const to = one.helpdeskTo ? [helpdeskTo!] : addresses(one.to);
      const lower = new Set(to.map((a) => a.toLowerCase()));
      const cc = [...new Set([...addresses(one.cc), ...(helpdeskTo && !one.helpdeskTo ? [helpdeskTo] : [])])].filter((a) => !lower.has(a.toLowerCase()));
      const privileged = !helpdeskTo && [...one.to, ...one.cc].every((d) => d.audience === 'client' || d.roles.includes('TENANT_ADMINS'));
      const single = !one.helpdeskTo && one.to.length === 1 ? nameOf(one.to[0].person) : null;
      // The link follows whoever the email is to (the customer's screen or the provider's).
      const audience: Audience = one.to[0]?.audience === 'client' ? 'client' : 'staff';
      try {
        await this.mailer.sendMail({
          to: to.join(', '), ...(cc.length ? { cc: cc.join(', ') } : {}),
          ...(await letter(audience, null, single, { privileged, fallbackGreeting: 'All' })),
        }, clientId);
      } catch (err) {
        this.logger.error(`Failed to email ${event} for ${cr.crNumber}`, err instanceof Error ? err.stack : String(err));
      }
      return;
    }

    const seen = new Set<string>();
    for (const d of mails) {
      const to = d.person.email!.trim();
      if (seen.has(to.toLowerCase())) continue;
      seen.add(to.toLowerCase());
      try {
        await this.mailer.sendMail({ to, ...(await letter(d.audience, d.role, nameOf(d.person))) }, clientId);
      } catch (err) {
        this.logger.error(`Failed to email ${event} for ${cr.crNumber}`, err instanceof Error ? err.stack : String(err));
      }
    }
    if (helpdeskTo && !seen.has(helpdeskTo.toLowerCase())) {
      try {
        await this.mailer.sendMail({ to: helpdeskTo, ...(await letter('staff', null, null)) }, clientId);
      } catch (err) {
        this.logger.error(`Failed to email the helpdesk ${event} for ${cr.crNumber}`, err instanceof Error ? err.stack : String(err));
      }
    }
  }

  private async peopleFor(
    clientId: string, role: PersonRole,
    cr: { customerCompanyId: string | null; functionalAgentUserId: string | null; fsdAgentUserId: string | null; createdBy: string | null },
  ): Promise<NotifyPerson[]> {
    const pick = { id: true, username: true, name: true, email: true } as const;
    switch (role) {
      case 'TENANT_ADMINS':
        return this.prisma.user.findMany({
          where: { clientId, isActive: true, customerCompanyId: null, userRoles: { some: { role: { name: 'Admin' } } } },
          select: pick,
        });
      case 'CLIENT_ADMIN':
        return cr.customerCompanyId
          ? this.prisma.user.findMany({
              where: { clientId, customerCompanyId: cr.customerCompanyId, isActive: true, userRoles: { some: { role: { name: 'CustomerAdmin' } } } },
              select: pick,
            })
          : [];
      case 'REQUESTOR':
        return cr.createdBy ? this.prisma.user.findMany({ where: { id: cr.createdBy, isActive: true }, select: pick }) : [];
      case 'FUNCTIONAL_AGENT':
        return cr.functionalAgentUserId
          ? this.prisma.user.findMany({ where: { id: cr.functionalAgentUserId, isActive: true }, select: pick })
          : [];
      // One person who is both agents is told once (planDelivery merges by person).
      case 'FSD_AGENT':
        return cr.fsdAgentUserId
          ? this.prisma.user.findMany({ where: { id: cr.fsdAgentUserId, isActive: true }, select: pick })
          : [];
      default:
        return []; // the ticket roles name nobody on a change request
    }
  }
}
