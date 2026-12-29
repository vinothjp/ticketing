import { renderLetter } from '../lib/letter-email';
import type { EmailTemplateContent } from '../email-templates/email-template-types';
import type { EmailTemplatesService } from '../email-templates/email-templates.service';

/**
 * Ticket emails, worded from the team lead's templates and drawn in the plain
 * letter layout (`lib/letter-email.ts`). Each event names the rows of its own
 * "Ticket Details" table (`fields`) — the Created email shows category and
 * department, the Assigned one the SLA due date, and so on — and the facts
 * behind them are loaded once per email event by `TicketsService.ticketEmailFacts`.
 */

/** Everything any ticket email can show. A blank value drops its row. */
export interface TicketEmailFacts {
  ticketId: string;
  ticketNumber: string;
  subject: string;
  category?: string | null;
  subCategory?: string | null;
  client?: string | null;
  product?: string | null;
  priority?: string | null;
  status?: string | null;
  createdDate?: string | null;
  requestedBy?: string | null;
  department?: string | null;
  assignedAgent?: string | null;
  /** Product · module · track — the consultant group the ticket is routed to. */
  assignedTeam?: string | null;
  dueDate?: string | null;
  resolvedDate?: string | null;
  closedDate?: string | null;
  description?: string | null;
  resolution?: string | null;
  /** By the tenant's own priority label, so a renamed value still counts. */
  isCritical?: boolean;
  /** The tenant's name — the sign-off reads "<orgName> Support Team". */
  orgName?: string | null;
  /** FRONTEND_URL; without it the email carries no link. */
  portalUrl?: string | null;
}

const FIELD_LABEL = {
  number: 'Ticket Number',
  subject: 'Subject',
  requestedBy: 'Requested By',
  client: 'Client',
  product: 'Product',
  department: 'Department',
  category: 'Category',
  subCategory: 'Subcategory',
  priority: 'Priority',
  status: 'Status',
  assignedTeam: 'Assigned Team',
  assignedAgent: 'Assigned Agent',
  createdDate: 'Created Date',
  dueDate: 'SLA Due Date',
  resolvedDate: 'Resolution Date',
  closedDate: 'Closed Date',
} as const;
export type TicketFieldKey = keyof typeof FIELD_LABEL;

/** A row: a known field, a known field under another label, or a one-off label/value pair. */
export type TicketField = TicketFieldKey | { key: TicketFieldKey; label: string } | [string, string | null | undefined];

/** One event's own wording. Every string is plain text — it is escaped on render. */
export interface TicketEmailContent {
  intro: string;
  fields: TicketField[];
  /** Unused — every ticket email now carries the description row. */
  description?: boolean;
  /** Adds the ticket's resolution notes under this title, e.g. "Resolution Details". */
  resolution?: string;
  /** Further rows at the end of the table, e.g. Reason for Reopening. */
  sections?: { title: string; body: string | null | undefined }[];
  outro?: string;
  /** The link line's label, e.g. "View Assigned Ticket". Default "View Ticket". */
  linkLabel?: string;
  /** The ticket path's query, e.g. "?tab=approvals". */
  linkQuery?: string;
  thanks?: string;
  /** Default "Best Regards". */
  signOff?: string;
}

const DESCRIPTION_MAX = 1200;
const clip = (s: string) => (s.length > DESCRIPTION_MAX ? `${s.slice(0, DESCRIPTION_MAX).trimEnd()}…` : s);

function value(f: TicketEmailFacts, key: TicketFieldKey): string | null | undefined {
  switch (key) {
    case 'number': return f.ticketNumber;
    case 'assignedAgent': return f.assignedAgent || 'Awaiting assignment';
    default: return f[key];
  }
}

const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const pad = (n: number) => String(n).padStart(2, '0');
/** Longest-first, as `frontend/src/lib/dateFormat.ts` matches them. */
const TOKEN = /yyyy|yy|MMMM|MMM|MM|M|dd|d|HH|hh|mm|ss|a/g;

/** The wall-clock fields of an instant in an IANA time zone (`Asia/Kolkata`); an unknown zone reads as UTC. */
function zonedParts(d: Date, timeZone?: string | null) {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC', hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(d);
  } catch {
    return zonedParts(d, 'UTC');
  }
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: n('year'), M: n('month'), d: n('day'), H: n('hour') % 24, m: n('minute'), s: n('second') };
}

/**
 * The zone's short name for a reader — `IST`, `GST`, `EST`, `GMT` — preferring
 * a letter abbreviation over a bare offset, which one locale or the other gives.
 */
export function timeZoneAbbr(d: Date, timeZone?: string | null): string {
  const name = (locale: string) => {
    try {
      return new Intl.DateTimeFormat(locale, { timeZone: timeZone || 'UTC', timeZoneName: 'short' })
        .formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? '';
    } catch {
      return '';
    }
  };
  const names = [name('en-US'), name('en-IN'), name('en-GB')].filter(Boolean);
  return names.find((v) => !/^(GMT|UTC)[+-]/.test(v)) ?? names[0] ?? 'UTC';
}

/**
 * An instant in the tenant's own token pattern (`Client.dateFormat`, plus
 * `timeFormat` for a stamp), mirroring the frontend renderer — read on the
 * tenant's wall clock (`Client.timeZone`), since the server runs on UTC.
 */
export function formatTenantDate(
  value: Date | string | null | undefined,
  pattern?: string | null,
  timeZone?: string | null,
): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const d = zonedParts(date, timeZone);
  const h12 = d.H % 12 || 12;
  return (pattern?.trim() || 'dd/MM/yyyy').replace(TOKEN, (t) => {
    switch (t) {
      case 'yyyy': return String(d.y);
      case 'yy': return pad(d.y % 100);
      case 'MMMM': return MONTHS_LONG[d.M - 1];
      case 'MMM': return MONTHS_LONG[d.M - 1].slice(0, 3);
      case 'MM': return pad(d.M);
      case 'M': return String(d.M);
      case 'dd': return pad(d.d);
      case 'd': return String(d.d);
      case 'HH': return pad(d.H);
      case 'hh': return pad(h12);
      case 'mm': return pad(d.m);
      case 'ss': return pad(d.s);
      case 'a': return d.H < 12 ? 'am' : 'pm';
      default: return t;
    }
  });
}

/** A date-and-time stamp for an email: `28/11/2026 18:58 IST`, in the tenant's formats and zone. */
export function formatTenantStamp(
  value: Date | string | null | undefined,
  org?: { dateFormat?: string | null; timeFormat?: string | null; timeZone?: string | null } | null,
): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pattern = `${org?.dateFormat?.trim() || 'dd/MM/yyyy'} ${org?.timeFormat?.trim() || 'HH:mm'}`;
  return `${formatTenantDate(date, pattern, org?.timeZone)} ${timeZoneAbbr(date, org?.timeZone)}`;
}

/**
 * Every ticket email's subject (client request): `<client name> <ticket number> <status>`.
 * `tag` is what goes last — `TICKET_STATUS` for an email sent because the status
 * moved (the ticket's live status label: In Progress, Resolved, Closed…), else the
 * event's own words ("Assigned", "SLA Breached"). The client is the company the
 * ticket is for, or "Internal Ticket / <provider>" (`TicketEmailFacts.client`).
 */
export const TICKET_STATUS = '\u0000status';
export function ticketSubject(facts: TicketEmailFacts, tag: string): string {
  const last = tag === TICKET_STATUS ? facts.status ?? '' : tag;
  return [facts.client ?? facts.orgName, facts.ticketNumber, last].filter((x) => !!x?.trim()).join(' ');
}

/** Render one ticket email. `greetName` null greets "Team" — a shared address or a group of staff. */
export function renderTicketEmail(
  facts: TicketEmailFacts,
  content: TicketEmailContent,
  greetName: string | null,
): { html: string; text: string } {
  const rows = content.fields.map((f): [string, string | null | undefined] =>
    Array.isArray(f) ? f
      : typeof f === 'string' ? [FIELD_LABEL[f], value(facts, f)]
        : [f.label, value(facts, f.key)]);
  // The descriptive blocks — Issue Description, the resolution, Reason for
  // Reopening, Latest Update… — are rows of the same table (client request),
  // not titled paragraphs under it. A blank one drops its row like any other.
  rows.push(
    // Every ticket email carries the description (client request).
    ...(facts.description?.trim()
      ? [['Description', clip(facts.description.trim())] as [string, string]]
      : []),
    ...(content.resolution ? [[content.resolution, facts.resolution] as [string, string | null | undefined]] : []),
    ...(content.sections ?? []).map((s): [string, string | null | undefined] => [s.title, s.body]),
  );
  const base = facts.portalUrl?.trim().replace(/\/$/, '');
  return renderLetter({
    greetName,
    intro: content.intro,
    table: { heading: 'Ticket Details', rows },
    outro: content.outro,
    link: { label: content.linkLabel ?? 'View Ticket', url: base ? `${base}/tickets/${facts.ticketId}${content.linkQuery ?? ''}` : null },
    thanks: content.thanks,
    signOff: content.signOff,
    orgName: facts.orgName,
  });
}

/** A ticket's facts as the details rows of a template read them. */
export function ticketFactMap(f: TicketEmailFacts): Record<string, string | null | undefined> {
  return {
    number: f.ticketNumber, subject: f.subject, requestedBy: f.requestedBy, client: f.client, product: f.product,
    department: f.department, category: f.category, subCategory: f.subCategory, priority: f.priority, status: f.status,
    assignedTeam: f.assignedTeam, assignedAgent: value(f, 'assignedAgent'), createdDate: f.createdDate, dueDate: f.dueDate,
    resolvedDate: f.resolvedDate, closedDate: f.closedDate,
    description: f.description?.trim() ? clip(f.description.trim()) : null,
    resolution: f.resolution,
  };
}

/** The placeholders every ticket email can use. */
export function ticketVars(f: TicketEmailFacts): Record<string, string | null | undefined> {
  return { client: f.client ?? f.orgName, ticketNumber: f.ticketNumber, subject: f.subject, status: f.status };
}

/**
 * Render a ticket email from its template (client request: the words are the
 * tenant's email templates). `vars` fill the placeholders, `extraFacts` are
 * the event's own rows (previous agent, the task…), `linkQuery` the ticket tab
 * the link opens.
 */
export function renderTicketTemplate(
  templates: Pick<EmailTemplatesService, 'compose'>,
  template: EmailTemplateContent,
  facts: TicketEmailFacts,
  opts: {
    vars?: Record<string, string | null | undefined>; extraFacts?: Record<string, string | null | undefined>; linkQuery?: string;
    greetName: string | null; fallbackGreeting?: string;
  },
): { subject: string; html: string; text: string } {
  const c = templates.compose(template, { ...ticketVars(facts), ...opts.vars }, { ...ticketFactMap(facts), ...opts.extraFacts });
  const base = facts.portalUrl?.trim().replace(/\/$/, '');
  const { html, text } = renderLetter({
    greetName: opts.greetName,
    fallbackGreeting: opts.fallbackGreeting,
    intro: c.intro,
    table: c.table,
    sections: c.sections,
    outro: c.outro,
    link: c.linkLabel ? { label: c.linkLabel, url: base ? `${base}/tickets/${facts.ticketId}${opts.linkQuery ?? ''}` : null } : undefined,
    thanks: c.thanks,
    signOff: c.signOff,
    orgName: facts.orgName,
  });
  return { subject: c.subject, html, text };
}
