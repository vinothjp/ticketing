import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationRulesService } from '../notification-rules/notification-rules.service';
import { MailerService } from '../mail/mailer.service';
import type { CrNotificationEvent } from '../notification-rules/notification-vocab';
import {
  planDelivery, rolesNamed, type Audience, type NotifyPerson, type PersonRole,
} from '../tickets/ticket-notify';
import { portalLink, renderLetter } from '../lib/letter-email';
import { CAB_STAGE } from './change-stage';

/** What one audience reads in the email. */
export interface CrWording {
  subject: string;
  intro: string;
  sections?: { title: string; body: string | null | undefined }[];
}

export interface CrEventContext {
  /** The person acting — never told of their own action. */
  actorId?: string | null;
  /** People a role names that only the call site knows (a task's assignee). */
  people?: Partial<Record<PersonRole, NotifyPerson[]>>;
  /** Wording per audience; `agent` falls back to `staff`. */
  client?: CrWording;
  staff?: CrWording;
  agent?: CrWording;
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
        billing: true, functionalAgentUserId: true, functionalAgentName: true, commercialAmount: true, createdBy: true,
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
      where: { id: clientId }, select: { name: true, currency: true, helpdeskEmail: true },
    });
    const helpdeskTo = helpdesk && org?.helpdeskEmail && EMAIL_RE.test(org.helpdeskEmail.trim()) ? org.helpdeskEmail.trim() : null;
    if (!mails.length && !helpdeskTo) return;
    if (!(await this.mailer.isConfigured(clientId))) {
      this.logger.warn(`SMTP not configured — ${event} for ${cr.crNumber} not emailed`);
      return;
    }

    const amount = cr.commercialAmount != null ? `${org?.currency ?? ''} ${Number(cr.commercialAmount).toFixed(2)}`.trim() : null;
    const letter = (audience: Audience, role: PersonRole | null, greet: string | null) => {
      const w = (audience === 'client' ? ctx.client : audience === 'agent' ? ctx.agent ?? ctx.staff : ctx.staff)
        ?? ctx.staff ?? ctx.client
        ?? { subject: `[${ctx.bellTitle}] - ${cr.crNumber}`, intro: `${ctx.bellTitle}.` };
      // What the change costs goes to the customer and the Admins only.
      const showAmount = !!amount && (audience === 'client' || role === 'TENANT_ADMINS');
      const rows: [string, string | null | undefined][] = [
        ['Change Request', cr.crNumber],
        ['Title', cr.title],
        ['Customer', cr.customer],
        // The CAB stage is the Admins' only (client request): other staff read Planning.
        ['Stage', cr.stage === CAB_STAGE && audience !== 'client' && role !== 'TENANT_ADMINS' ? 'Planning' : cr.stage],
        ['Type', cr.billing === 'COMMERCIAL' ? 'Commercial' : cr.billing === 'FREE' ? 'Free' : null],
        ['Functional agent', cr.functionalAgentName],
        ...(showAmount ? [['Commercial amount', amount] as [string, string]] : []),
      ];
      const { html, text } = renderLetter({
        greetName: greet,
        intro: w.intro,
        table: { heading: 'Change Request Details', rows: rows.filter(([, v]) => !!v) },
        sections: w.sections,
        link: { label: 'View Change Request', url: portalLink(pathFor(audience)) },
        orgName: org?.name,
      });
      return { subject: w.subject, html, text };
    };

    const seen = new Set<string>();
    for (const d of mails) {
      const to = d.person.email!.trim();
      if (seen.has(to.toLowerCase())) continue;
      seen.add(to.toLowerCase());
      try {
        await this.mailer.sendMail({ to, ...letter(d.audience, d.role, nameOf(d.person)) }, clientId);
      } catch (err) {
        this.logger.error(`Failed to email ${event} for ${cr.crNumber}`, err instanceof Error ? err.stack : String(err));
      }
    }
    if (helpdeskTo && !seen.has(helpdeskTo.toLowerCase())) {
      try {
        await this.mailer.sendMail({ to: helpdeskTo, ...letter('staff', null, null) }, clientId);
      } catch (err) {
        this.logger.error(`Failed to email the helpdesk ${event} for ${cr.crNumber}`, err instanceof Error ? err.stack : String(err));
      }
    }
  }

  private async peopleFor(
    clientId: string, role: PersonRole,
    cr: { customerCompanyId: string | null; functionalAgentUserId: string | null; createdBy: string | null },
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
      default:
        return []; // the ticket roles name nobody on a change request
    }
  }
}
