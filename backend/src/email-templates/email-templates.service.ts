import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationRulesService } from '../notification-rules/notification-rules.service';
import { BUG_EVENTS, CR_EVENTS, LEAVE_EVENTS, NOTIFICATION_EVENTS, TICKET_EVENTS } from '../notification-rules/notification-vocab';
import { AUDIENCE, type PersonRole } from '../tickets/ticket-notify';
import { portalLink, renderLetter, type LetterEmail } from '../lib/letter-email';
import { CR_EMAIL_DEFAULTS, CR_EMAIL_FIELDS, CR_PLACEHOLDERS } from './cr-email-defaults';
import { LEAVE_EMAIL_DEFAULTS, LEAVE_EMAIL_FIELDS, LEAVE_PLACEHOLDERS } from './leave-email-defaults';
import { BUG_CLOSED_AUTO, BUG_EMAIL_DEFAULTS, BUG_EMAIL_FIELDS, BUG_PLACEHOLDERS, BUG_VARIANTS } from './bug-email-defaults';
import {
  TICKET_EMAIL_DEFAULTS, TICKET_EMAIL_FIELDS, TICKET_PLACEHOLDERS, TICKET_VARIANTS, genericTicketEmail,
} from './ticket-email-defaults';
import { OTHER_EVENTS, OTHER_EVENT_KEYS, otherFields } from './other-email-defaults';
import { ONE_EMAIL_RECIPIENT, standardLetter } from './one-email-defaults';
import {
  TEXT_ROW, fillPlaceholders, type Audience, type EmailFieldDef, type EmailFieldRef, type EmailSection,
  type EmailTemplateContent, type PlaceholderDef,
} from './email-template-types';

/** The domains the screen filters by. Ticket and "other" emails join in later parts. */
export type EmailDomain = 'TICKET' | 'CR' | 'BUG' | 'LEAVE' | 'OTHER';

interface DomainDef {
  events: readonly string[];
  /** event → variant ('' = the only one) → recipient role or audience → wording. */
  defaults: Record<string, Record<string, Record<string, EmailTemplateContent>>>;
  variants?: Record<string, { key: string; label: string }[]>;
  fields: EmailFieldDef[];
  placeholders: PlaceholderDef[];
  /** Whose wording a helpdesk address reads when it is emailed on its own. */
  helpdeskOrder: string[];
  /**
   * A recipient no wording was written for: the domain's plain notice (tickets),
   * or — without one — another audience's wording (change requests), as before.
   */
  generic?: (event: string, audience: Audience) => EmailTemplateContent;
  /** The app path a domain's link and preview point at. */
  previewPath: string;
  /** Per-event rows / placeholders, when they differ by event ("Other"). */
  eventFields?: (event: string) => EmailFieldDef[];
  eventPlaceholders?: (event: string) => PlaceholderDef[];
  /** Recipients fixed by the sending flow ("Other") — shown, not configurable. */
  fixedRecipients?: (event: string) => { key: string; label: string }[];
}

const DOMAINS: Partial<Record<EmailDomain, DomainDef>> = {
  TICKET: {
    events: TICKET_EVENTS, defaults: TICKET_EMAIL_DEFAULTS, variants: TICKET_VARIANTS,
    fields: TICKET_EMAIL_FIELDS, placeholders: TICKET_PLACEHOLDERS,
    helpdeskOrder: ['client', 'staff', 'agent'], generic: genericTicketEmail, previewPath: '/tickets',
  },
  OTHER: {
    events: OTHER_EVENT_KEYS,
    defaults: Object.fromEntries(OTHER_EVENT_KEYS.map((e) => [e, Object.fromEntries(
      Object.entries(OTHER_EVENTS[e].defaults).map(([v, t]) => [v, { [OTHER_EVENTS[e].recipient.key]: t }]),
    )])),
    variants: Object.fromEntries(OTHER_EVENT_KEYS.filter((e) => OTHER_EVENTS[e].variants).map((e) => [e, OTHER_EVENTS[e].variants!])),
    fields: [], placeholders: [],
    eventFields: otherFields,
    eventPlaceholders: (e) => OTHER_EVENTS[e]?.placeholders ?? [],
    fixedRecipients: (e) => (OTHER_EVENTS[e] ? [OTHER_EVENTS[e].recipient] : []),
    helpdeskOrder: [], previewPath: '/',
  },
  CR: {
    events: CR_EVENTS,
    defaults: Object.fromEntries(Object.entries(CR_EMAIL_DEFAULTS).map(([e, byAudience]) => [e, { '': byAudience as Record<string, EmailTemplateContent> }])),
    fields: CR_EMAIL_FIELDS, placeholders: CR_PLACEHOLDERS,
    helpdeskOrder: ['staff', 'client', 'agent'], previewPath: '/change-requests',
  },
  // Ticketing Bug Reporting (client request).
  BUG: {
    events: BUG_EVENTS,
    defaults: Object.fromEntries(Object.entries(BUG_EMAIL_DEFAULTS).map(([e, byAudience]) => [e, e === 'BUG_CLOSED'
      ? { reporter: byAudience as Record<string, EmailTemplateContent>, auto: BUG_CLOSED_AUTO as Record<string, EmailTemplateContent> }
      : { '': byAudience as Record<string, EmailTemplateContent> }] as [string, Record<string, Record<string, EmailTemplateContent>>])),
    variants: BUG_VARIANTS,
    fields: BUG_EMAIL_FIELDS, placeholders: BUG_PLACEHOLDERS,
    helpdeskOrder: ['staff', 'agent', 'client'], previewPath: '/bug-reports',
  },
  // Leave & Permission (client request) — one event each for leave and permission.
  LEAVE: {
    events: LEAVE_EVENTS,
    defaults: Object.fromEntries(Object.entries(LEAVE_EMAIL_DEFAULTS).map(([e, byAudience]) => [e, { '': byAudience as Record<string, EmailTemplateContent> }])),
    fields: LEAVE_EMAIL_FIELDS, placeholders: LEAVE_PLACEHOLDERS,
    helpdeskOrder: ['staff', 'agent', 'client'], previewPath: '/leave',
  },
};

/** Made-up values the preview fills a template with. */
const SAMPLES: Partial<Record<EmailDomain, { vars: Record<string, string>; facts: Record<string, string> }>> = {
  TICKET: {
    vars: {
      client: 'Initech Inc', ticketNumber: 'TCK-000123', subject: 'Invoice posting fails', status: 'In Progress',
      by: 'Ravi Kumar', to: 'Sara Iqbal', from: 'Arjun Das', approverName: 'Ivan Petrov', info: 'Please share a screenshot of the error.',
      response: 'Screenshot attached.', latestUpdate: 'We have reproduced the issue.', remarks: 'Waiting on a fix from the vendor.',
      reason: 'The issue came back after the update.', reopenedBy: 'by Ravi Kumar', days: '3', delay: '5 hours',
      escalatedTo: 'Meera Pillai', taskCode: 'T-001', taskTitle: 'Check the posting job', category: 'Basis', note: 'Still failing',
    },
    facts: {
      number: 'TCK-000123', subject: 'Invoice posting fails', requestedBy: 'Priya Sharma', client: 'Initech Inc', product: 'SAP Business One',
      department: 'Finance', category: 'Application', subCategory: 'Posting', priority: 'High', status: 'In Progress',
      assignedTeam: 'SAP Business One · Finance · Functional', assignedAgent: 'Sara Iqbal', createdDate: '05/12/2026 10:30 IST',
      dueDate: '06/12/2026 10:30 IST', resolvedDate: '05/12/2026 16:00 IST', closedDate: '08/12/2026 16:00 IST',
      description: 'Posting an invoice shows an error.', resolution: 'The posting period was opened.', previousAgent: 'Arjun Das',
      newAgent: 'Sara Iqbal', previousStatus: 'Resolved', slaBreachDate: '06/12/2026 10:30 IST', delayDuration: '5 hours',
      task: 'T-001 — Check the posting job', taskAssignee: 'Sara Iqbal', taskDetails: 'Look at the job log.',
    },
  },
  OTHER: {
    vars: {
      client: 'Initech Inc', ticketNumber: 'TCK-000123', subject: 'Invoice posting fails', status: 'Open', who: 'Priya Sharma (Initech Inc)',
      templateName: 'Incident', forClient: '', forwardedBy: 'Ivan Petrov', company: 'Initech Inc', crNumber: 'CR-000045',
      reason: 'the client has automatic assignment turned off', approverName: 'Ivan Petrov', by: 'Meera Pillai', note: 'Please raise a new ticket.',
      ticketSubject: 'Invoice posting fails', requestedBy: 'Sara Iqbal', asset: 'LAP-0417 — Dell Latitude', assetCode: 'LAP-0417',
      assetName: 'Dell Latitude', assetType: 'Laptop', remarks: 'Needed for the site visit.', title: 'AMC for SAP Business One ends in 30 day(s)',
      summary: 'The AMC for SAP Business One ends on Mon Jan 05 2027. Renew to keep service running.', pct: '85', agreedHours: '100',
      usedHours: '85', remainingHours: '15', thresholdPct: '80', provider: 'Acme Corp', loginUrl: 'https://portal.example.com/login',
      username: 'ivan.petrov', email: 'ivan@example.com', password: 'Temp@1234', host: 'smtp.example.com', address: 'support@example.com',
      sentAt: 'Mon, 07 Dec 2026 10:30:00 GMT',
    },
    facts: {},
  },
  CR: {
    vars: {
      crNumber: 'CR-000123', crTitle: 'New interface for mobile', customer: 'Initech Inc', description: 'Add a mobile-friendly order screen.',
      comment: 'Billed on time and material.', reason: 'Looks good to us.', agentName: 'Sara Iqbal', message: 'Please share the test data.',
      taskTitle: 'Configure the order screen', defectCode: 'D-001', defectDescription: 'Save fails on the order screen.',
      scenario: '1. Master screen validation', review: 'The change works well for our team.',
    },
    facts: {
      crNumber: 'CR-000123', title: 'New interface for mobile', customer: 'Initech Inc', stage: 'Implementation', type: 'Commercial',
      functionalAgent: 'Sara Iqbal', fsdAgent: 'Ravi Kumar', amount: 'USD 1500.00', product: 'SAP Business One', module: 'Sales',
    },
  },
  BUG: {
    vars: {
      bugNumber: 'BUG-000012', subject: 'Status dropdown is empty', reportedBy: 'Priya Sharma', by: 'Priya Sharma',
      reason: 'The dropdown is still empty after the update.', comment: 'It happens only on the ticket list.', days: '3',
    },
    facts: {
      bugNumber: 'BUG-000012', subject: 'Status dropdown is empty', screen: 'Tickets › Ticket list', severity: 'High', status: 'Fixed',
      reportedBy: 'Priya Sharma', reportedOn: '11/12/2026 10:30 IST', developer: 'Ravi Kumar',
      description: 'The status dropdown on the ticket list shows no options.',
      resolution: 'The status list was not loading for new tenants; it now seeds on first use.',
    },
  },
  LEAVE: {
    vars: {
      requestNumber: 'LV-000012', kind: 'Leave', employee: 'Priya Sharma', dates: '22/12/2026 to 24/12/2026',
      by: 'Ravi Kumar', note: 'Enjoy the break.',
    },
    facts: {
      requestNumber: 'LV-000012', employee: 'Priya Sharma', employeeId: 'EMP-104', kind: 'Leave', leaveType: 'Casual',
      dates: '22/12/2026 to 24/12/2026', dayPart: 'Full day', duration: '3 days', reason: 'Family function',
      status: 'Approved', decidedBy: 'Ravi Kumar', decisionNote: 'Enjoy the break.',
    },
  },
};

const domainOf = (event: string): EmailDomain | null =>
  (Object.keys(DOMAINS) as EmailDomain[]).find((d) => DOMAINS[d]!.events.includes(event)) ?? null;

/** Who reads an email decides which default wording applies. */
const audienceOf = (recipient: string): Audience =>
  recipient === 'HELPDESK_EMAIL' ? 'staff' : AUDIENCE[recipient as PersonRole] ?? 'staff';

const FALLBACK: Record<Audience, Audience[]> = {
  client: ['client', 'staff', 'agent'],
  agent: ['agent', 'staff', 'client'],
  staff: ['staff', 'client', 'agent'],
};

/** A section whose every line starts with "- " is a bullet list. */
const asList = (body: string): string | string[] => {
  const lines = body.split('\n').filter((l) => l.trim());
  return lines.length && lines.every((l) => l.trimStart().startsWith('- ')) ? lines.map((l) => l.trimStart().slice(2)) : body;
};

const asFields = (v: Prisma.JsonValue): EmailFieldRef[] =>
  Array.isArray(v) ? (v as unknown as EmailFieldRef[]).filter((f) => f && typeof f.key === 'string') : [];
const asSections = (v: Prisma.JsonValue): EmailSection[] =>
  Array.isArray(v) ? (v as unknown as EmailSection[]).filter((s) => s && typeof s.title === 'string') : [];

/**
 * Every email's words come from here (client request): an organization's edited
 * template for that event and recipient, else the built-in default — which is
 * the wording the app sent before templates existed, so nothing changes until
 * an Admin edits one. Senders supply only the facts and placeholder values.
 */
@Injectable()
export class EmailTemplatesService {
  constructor(
    private prisma: PrismaService,
    private rules: NotificationRulesService,
  ) {}

  /** The built-in default for one event, recipient and situation. */
  defaultFor(event: string, recipient: string, variant = ''): EmailTemplateContent {
    const domain = domainOf(event);
    if (!domain) return { subject: event, intro: '', fields: [], sections: [] };
    const d = DOMAINS[domain]!;
    const byVariant = d.defaults[event] ?? {};
    const table = byVariant[variant] ?? byVariant[''] ?? Object.values(byVariant)[0] ?? {};
    // The one email (a starred event): one standard letter for To and CC alike.
    if (recipient === ONE_EMAIL_RECIPIENT) {
      const wording = Object.keys(table).length || !d.generic ? table : { staff: d.generic(event, 'staff'), client: d.generic(event, 'client') };
      return standardLetter(event, wording);
    }
    const helpdesk = recipient === 'HELPDESK_EMAIL';
    const audience = audienceOf(recipient);
    const keys = helpdesk ? d.helpdeskOrder : [recipient, audience, ...(d.generic ? [] : FALLBACK[audience].slice(1))];
    for (const k of keys) if (table[k]) return structuredClone(table[k]);
    if (d.generic) return d.generic(event, helpdesk ? 'staff' : audience);
    return { subject: event, intro: '', fields: [], sections: [] };
  }

  /**
   * The situations this recipient's email differs in — none when it reads the
   * same in all of them (then it has one template).
   */
  variantsFor(event: string, recipient: string) {
    const domain = domainOf(event);
    const list = (domain && DOMAINS[domain]!.variants?.[event]) || [];
    if (list.length < 2) return [];
    const shapes = new Set(list.map((v) => JSON.stringify(this.defaultFor(event, recipient, v.key))));
    return shapes.size > 1 ? list : [];
  }

  /** The variant a template is stored under: '' when the recipient's email has no variants. */
  private storedVariant(event: string, recipient: string, variant: string) {
    return this.variantsFor(event, recipient).some((v) => v.key === variant) ? variant : '';
  }

  /** What an email for this event, recipient and situation is built from. */
  async effective(clientId: string | null | undefined, event: string, recipient: string, variant = ''): Promise<EmailTemplateContent & { custom: boolean }> {
    // No organization (a platform-level send): the built-in wording.
    if (!clientId) return { ...this.defaultFor(event, recipient, variant), custom: false };
    const stored = this.storedVariant(event, recipient, variant);
    const row = await this.prisma.emailTemplate.findUnique({
      where: { clientId_event_recipient_variant: { clientId, event, recipient, variant: stored } },
    });
    if (!row) return { ...this.defaultFor(event, recipient, variant), custom: false };
    return {
      subject: row.subject, intro: row.intro, tableHeading: row.tableHeading, fields: asFields(row.fields),
      sections: asSections(row.sections), outro: row.outro, thanks: row.thanks, signOff: row.signOff,
      linkLabel: row.linkLabel, custom: true,
    };
  }

  /**
   * The letter for one email: placeholders filled, the details rows looked up
   * in `facts` (a fact the sender withholds — e.g. the amount for staff — is
   * simply blank, and a blank row is left out by the letter).
   */
  compose(
    t: EmailTemplateContent, vars: Record<string, string | null | undefined>, facts: Record<string, string | null | undefined>,
  ): { subject: string } & Omit<LetterEmail, 'greetName' | 'orgName' | 'link'> & { linkLabel: string | null } {
    const fill = (s?: string | null) => fillPlaceholders(s, vars);
    return {
      // A blank placeholder must not leave a double space ("<client> TCK-1 Assigned").
      subject: fill(t.subject).replace(/\s+/g, ' ').trim(),
      intro: fill(t.intro),
      table: t.tableHeading && t.fields.length
        ? {
            heading: fill(t.tableHeading),
            rows: t.fields.map((f) => [f.label, f.key === TEXT_ROW ? fill(f.value) : facts[f.key]] as [string, string | null | undefined]),
          }
        : undefined,
      sections: t.sections.map((s) => ({ title: fill(s.title), body: asList(fill(s.body)) })),
      outro: fill(t.outro) || undefined,
      thanks: fill(t.thanks) || undefined,
      signOff: fill(t.signOff) || undefined,
      linkLabel: t.linkLabel ? fill(t.linkLabel) : null,
    };
  }

  /**
   * A whole email from its template — for the senders that are not ticket or
   * change request events ("Other"). `linkUrl` is where the link line points
   * (none = no link); `fallbackGreeting` greets a letter with no name.
   */
  async render(
    clientId: string | null | undefined, event: string, recipient: string,
    o: {
      variant?: string; vars?: Record<string, string | null | undefined>; facts?: Record<string, string | null | undefined>;
      greetName?: string | null; fallbackGreeting?: string; linkUrl?: string | null; orgName?: string | null;
    },
  ): Promise<{ subject: string; html: string; text: string }> {
    const t = await this.effective(clientId, event, recipient, o.variant ?? '');
    const c = this.compose(t, o.vars ?? {}, o.facts ?? {});
    const { html, text } = renderLetter({
      greetName: o.greetName, fallbackGreeting: o.fallbackGreeting,
      intro: c.intro, table: c.table, sections: c.sections, outro: c.outro, thanks: c.thanks, signOff: c.signOff,
      link: c.linkLabel ? { label: c.linkLabel, url: o.linkUrl ?? null } : undefined,
      orgName: o.orgName,
    });
    return { subject: c.subject, html, text };
  }

  // ---- the screen -------------------------------------------------------------

  private assertEvent(event: string) {
    if (!domainOf(event)) throw new NotFoundException('This event has no email template yet');
  }

  /** The domain's rows and placeholders, for the editor. */
  catalog(event: string) {
    const domain = domainOf(event);
    if (!domain) throw new NotFoundException('This event has no email template yet');
    const d = DOMAINS[domain]!;
    return {
      domain,
      fields: d.eventFields?.(event) ?? d.fields,
      placeholders: d.eventPlaceholders?.(event) ?? d.placeholders,
    };
  }

  /** The domain's link path (ticket / change request screens). */
  linkPath(event: string) {
    const domain = domainOf(event);
    return domain ? DOMAINS[domain]!.previewPath : '/';
  }

  /** Which events have templates — the screen's template button shows for these. */
  templatedEvents() {
    return NOTIFICATION_EVENTS.filter((e) => !!domainOf(e));
  }

  /** The "Other" emails, each with its fixed recipient — the screen's Other filter. */
  otherEvents() {
    return OTHER_EVENT_KEYS.map((event) => ({ event, label: OTHER_EVENTS[event].label, recipient: OTHER_EVENTS[event].recipient }));
  }

  /**
   * The event's recipients, each with its template: the tenant's Email
   * Configuration rows (email ticked), or an "Other" email's fixed recipient.
   */
  async forEvent(clientId: string, event: string) {
    this.assertEvent(event);
    const d = DOMAINS[domainOf(event)!]!;
    const fixed = d.fixedRecipients?.(event);
    // The full matrix, not forEvent: a switched-off event's templates stay editable.
    const rows = fixed ? [] : (await this.rules.list(clientId)).filter((r) => r.event === event);
    // A starred event sends one email to everyone, so it has the one template.
    const starred = !fixed && (await this.rules.mainFor(clientId, event as never, rows));
    const recipients = fixed
      ? fixed.map((r) => r.key)
      : starred ? [ONE_EMAIL_RECIPIENT]
        : [...new Set(rows.filter((r) => r.email).flatMap((r) => r.recipients))];
    return {
      event,
      label: OTHER_EVENTS[event]?.label ?? null,
      recipientLabels: Object.fromEntries((fixed ?? []).map((r) => [r.key, r.label])),
      ...this.catalog(event),
      recipients: await Promise.all(recipients.map(async (recipient) => {
        const variants = this.variantsFor(event, recipient);
        return {
          recipient,
          variants: variants.length
            ? await Promise.all(variants.map(async (v) => ({ variant: v.key, label: v.label, template: await this.effective(clientId, event, recipient, v.key) })))
            : [{ variant: '', label: null, template: await this.effective(clientId, event, recipient) }],
        };
      })),
    };
  }

  async save(clientId: string, event: string, recipient: string, variant: string, dto: EmailTemplateContent, actorId: string) {
    this.assertEvent(event);
    const stored = this.storedVariant(event, recipient, variant);
    if (!dto.subject?.trim()) throw new BadRequestException('The subject cannot be empty');
    if (!dto.intro?.trim()) throw new BadRequestException('The opening text cannot be empty');
    const known = new Set(this.catalog(event).fields.map((f) => f.key));
    const fields = (dto.fields ?? [])
      .filter((f) => known.has(f.key) || f.key === TEXT_ROW)
      .map((f) => (f.key === TEXT_ROW
        ? { key: TEXT_ROW, label: f.label?.trim() || 'Note', value: f.value ?? '' }
        : { key: f.key, label: f.label?.trim() || f.key }));
    const sections = (dto.sections ?? []).filter((s) => s.title?.trim()).map((s) => ({ title: s.title.trim(), body: s.body ?? '' }));
    const data = {
      subject: dto.subject.trim(), intro: dto.intro, tableHeading: dto.tableHeading?.trim() || null,
      fields: fields as unknown as Prisma.InputJsonValue, sections: sections as unknown as Prisma.InputJsonValue,
      outro: dto.outro?.trim() || null, thanks: dto.thanks?.trim() || null, signOff: dto.signOff?.trim() || null,
      linkLabel: dto.linkLabel?.trim() || null, updatedBy: actorId,
    };
    await this.prisma.emailTemplate.upsert({
      where: { clientId_event_recipient_variant: { clientId, event, recipient, variant: stored } },
      create: { clientId, event, recipient, variant: stored, ...data },
      update: data,
    });
    return this.effective(clientId, event, recipient, variant);
  }

  /** The email as it would look, with sample values — the editor's preview. */
  async preview(clientId: string, event: string, recipient: string, t: EmailTemplateContent) {
    const { domain } = this.catalog(event);
    const sample = SAMPLES[domain] ?? { vars: {}, facts: {} };
    const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { name: true } });
    const c = this.compose(
      { ...t, fields: t.fields ?? [], sections: t.sections ?? [] },
      sample.vars,
      sample.facts,
    );
    const { html } = renderLetter({
      greetName: audienceOf(recipient) === 'client' ? 'Priya Sharma' : 'Ravi Kumar',
      intro: c.intro, table: c.table, sections: c.sections, outro: c.outro, thanks: c.thanks, signOff: c.signOff,
      link: c.linkLabel ? { label: c.linkLabel, url: portalLink(this.linkPath(event)) ?? 'https://your-portal/…' } : undefined,
      orgName: org?.name,
    });
    return { subject: c.subject, html };
  }

  /** Back to the built-in wording. */
  async reset(clientId: string, event: string, recipient: string, variant = '') {
    this.assertEvent(event);
    await this.prisma.emailTemplate.deleteMany({ where: { clientId, event, recipient, variant: this.storedVariant(event, recipient, variant) } });
    return this.effective(clientId, event, recipient, variant);
  }
}
