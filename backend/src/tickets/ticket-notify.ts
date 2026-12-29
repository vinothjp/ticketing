import type { NotificationEvent, NotificationRecipient } from '../notification-rules/notification-vocab';
import type { TicketEmailContent } from './ticket-email';

/**
 * Who hears of a ticket event, and how, is the tenant's Email Configuration
 * matrix (`NotificationRule`). This file is the pure half of that: turning the
 * event's rows plus the people each recipient role names into one delivery per
 * person. `TicketsService.fireEvent` resolves the people and sends.
 */

/** Which wording a person gets: the client's, the working agent's, or a staff watcher's. */
export type Audience = 'client' | 'agent' | 'staff';
export type PersonRole = Exclude<NotificationRecipient, 'HELPDESK_EMAIL'>;

export const AUDIENCE: Record<PersonRole, Audience> = {
  REQUESTOR: 'client',
  CLIENT_ADMIN: 'client',
  ASSIGNED_AGENT: 'agent',
  NEW_ASSIGNED_AGENT: 'agent',
  PREVIOUS_AGENT: 'agent',
  PROJECT_MANAGER: 'staff',
  TENANT_ADMINS: 'staff',
  // Both work the task, so they read the agent's wording.
  TASK_ASSIGNEE: 'agent',
  TECHNICAL_LEAD: 'agent',
  FUNCTIONAL_AGENT: 'agent',
  FSD_AGENT: 'agent',
  DEFECT_ASSIGNEE: 'agent',
  // Bug reports: the developer works it; the reporter reads the "requester" wording.
  DEVELOPER: 'agent',
  BUG_REPORTER: 'client',
  // Leave: the approver acts on it; the employee reads the "your request" wording.
  LEAVE_APPROVER: 'agent',
  LEAVE_EMPLOYEE: 'client',
};

/**
 * One person named by two roles (an Admin who is also the agent) is told once,
 * in the wording of the most specific role.
 */
const ROLE_PRIORITY: PersonRole[] = [
  'TASK_ASSIGNEE', 'TECHNICAL_LEAD', 'FUNCTIONAL_AGENT', 'FSD_AGENT', 'DEVELOPER', 'BUG_REPORTER',
  'LEAVE_APPROVER', 'LEAVE_EMPLOYEE', 'NEW_ASSIGNED_AGENT', 'PREVIOUS_AGENT', 'ASSIGNED_AGENT', 'REQUESTOR', 'CLIENT_ADMIN',
  'PROJECT_MANAGER', 'TENANT_ADMINS',
];
/** Client sends go first, so the helpdesk copy rides on the client's email, as it always did. */
const AUDIENCE_ORDER: Audience[] = ['client', 'agent', 'staff'];

/** A person a role resolves to. `id` null = an address only (a requester with no login). */
export interface NotifyPerson {
  id: string | null;
  email: string | null;
  name?: string | null;
  username?: string | null;
}

export interface Delivery {
  person: NotifyPerson;
  role: PersonRole;
  /** Every role naming this person on the event (the one-email split reads them). */
  roles: PersonRole[];
  audience: Audience;
  email: boolean;
  bell: boolean;
}

export interface RuleRow {
  recipients: string[];
  email: boolean;
  bell: boolean;
}

const personKey = (p: NotifyPerson) => p.id ?? `mail:${p.email?.trim().toLowerCase() ?? ''}`;

/**
 * Merge an event's rows into one delivery per person. A person's email and bell
 * are the union over every row naming them; a bell needs a user to land on, so
 * an address-only person (or the helpdesk) only ever takes the email. `helpdesk`
 * says whether any row emails the helpdesk address.
 */
export function planDelivery(
  rows: RuleRow[],
  people: Partial<Record<PersonRole, NotifyPerson[]>>,
  skip: (p: NotifyPerson, role: PersonRole) => boolean = () => false,
): { deliveries: Delivery[]; helpdesk: boolean } {
  const byKey = new Map<string, Delivery>();
  let helpdesk = false;
  for (const r of rows) {
    for (const role of r.recipients) {
      if (role === 'HELPDESK_EMAIL') {
        helpdesk ||= r.email;
        continue;
      }
      if (!(role in AUDIENCE)) continue;
      const pr = role as PersonRole;
      for (const p of people[pr] ?? []) {
        if (skip(p, pr)) continue;
        const key = personKey(p);
        if (key === 'mail:') continue;
        const d = byKey.get(key);
        if (!d) {
          byKey.set(key, { person: p, role: pr, roles: [pr], audience: AUDIENCE[pr], email: r.email, bell: r.bell && !!p.id });
          continue;
        }
        if (!d.roles.includes(pr)) d.roles.push(pr);
        if (ROLE_PRIORITY.indexOf(pr) < ROLE_PRIORITY.indexOf(d.role)) {
          d.role = pr;
          d.audience = AUDIENCE[pr];
        }
        d.email ||= r.email;
        d.bell ||= r.bell && !!p.id;
      }
    }
  }
  const deliveries = [...byKey.values()].sort(
    (a, b) => AUDIENCE_ORDER.indexOf(a.audience) - AUDIENCE_ORDER.indexOf(b.audience),
  );
  return { deliveries, helpdesk };
}

/** The recipient used on the one email when it has no starred recipient of its own. */
export const ONE_EMAIL = 'ONE_EMAIL';

/** An event's recipients in the screen's order (rows in order, then each row's recipients). */
export function recipientsInOrder(rows: RuleRow[]): string[] {
  return [...new Set(rows.flatMap((r) => r.recipients))];
}

/**
 * The one-email split (client request): with a starred recipient the event goes
 * out as one email — the starred recipient in To, everyone else it emails on CC.
 * When the starred recipient names nobody here (no agent yet), the next emailed
 * recipient in the screen's order takes To. `helpdesk` = the helpdesk address is
 * emailed on this event. Null when the event has no star: separate emails.
 */
export function splitOneEmail(
  mails: Delivery[], main: string | null | undefined, order: string[], helpdesk: string | null,
): { to: Delivery[]; cc: Delivery[]; helpdeskTo: boolean } | null {
  if (!main) return null;
  const tries = [main, ...order.filter((r) => r !== main)];
  for (const r of tries) {
    if (r === 'HELPDESK_EMAIL') {
      if (helpdesk) return { to: [], cc: mails, helpdeskTo: true };
      continue;
    }
    const to = mails.filter((d) => d.roles.includes(r as PersonRole));
    if (to.length) return { to, cc: mails.filter((d) => !to.includes(d)), helpdeskTo: false };
  }
  return mails.length || helpdesk ? { to: mails, cc: [], helpdeskTo: false } : null;
}

/** The roles any of an event's rows name — only these are worth looking up. */
export function rolesNamed(rows: RuleRow[]): Set<PersonRole> {
  const out = new Set<PersonRole>();
  for (const r of rows) for (const x of r.recipients) if (x in AUDIENCE) out.add(x as PersonRole);
  return out;
}

export interface EventMail {
  subject: string;
  content: TicketEmailContent;
}
export interface EventBell {
  type: string;
  title: string;
  body: string;
  link?: string;
}

/** How each event reads when no wording was written for the audience an admin added to it. */
const EVENT_TITLE: Record<NotificationEvent, string> = {
  TICKET_CREATED: 'Ticket Created',
  TICKET_ASSIGNED: 'Ticket Assigned',
  TICKET_REASSIGNED: 'Ticket Reassigned',
  TICKET_ACCEPTED: 'Ticket Accepted',
  INFO_REQUESTED: 'Additional Information Requested',
  REQUESTER_RESPONDED: 'Client Response',
  TICKET_IN_PROGRESS: 'Ticket In Progress',
  TICKET_RESOLVED: 'Ticket Resolved',
  TICKET_REOPENED: 'Ticket Reopened',
  TICKET_CLOSED: 'Ticket Closed',
  SLA_BREACHED: 'SLA Breached',
  TICKET_ESCALATED: 'Ticket Escalated',
  TASK_ASSIGNED: 'Task Assigned',
  TECHNICAL_ASSISTANCE_REQUESTED: 'Technical Assistance Requested',
};
const EVENT_PHRASE: Record<NotificationEvent, string> = {
  TICKET_CREATED: 'has been created',
  TICKET_ASSIGNED: 'has been assigned',
  TICKET_REASSIGNED: 'has been reassigned',
  TICKET_ACCEPTED: 'has been accepted by the support team',
  INFO_REQUESTED: 'is waiting for additional information from the requester',
  REQUESTER_RESPONDED: 'has a response from the requester',
  TICKET_IN_PROGRESS: 'is now in progress',
  TICKET_RESOLVED: 'has been resolved',
  TICKET_REOPENED: 'has been reopened',
  TICKET_CLOSED: 'has been closed',
  SLA_BREACHED: 'has breached its SLA',
  TICKET_ESCALATED: 'has been escalated',
  TASK_ASSIGNED: 'has a task assigned',
  TECHNICAL_ASSISTANCE_REQUESTED: 'needs technical assistance',
};

/** The fallback letter for an (event, audience) pair the call site wrote no wording for. */
export function fallbackMail(event: NotificationEvent, audience: Audience, ticketNumber: string): EventMail {
  const phrase = EVENT_PHRASE[event];
  return {
    subject: EVENT_TITLE[event],
    content:
      audience === 'client'
        ? {
            intro: `This is to inform you that your support ticket ${phrase}.`,
            fields: ['number', 'subject', 'priority', 'status', 'assignedAgent'],
            outro: 'You can track the status of your request through the ticketing portal.',
          }
        : {
            intro: `The following support ticket ${phrase}.`,
            fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent', 'dueDate'],
          },
  };
}

export function fallbackBell(event: NotificationEvent, label: string, detail?: string | null): EventBell {
  return { type: event, title: EVENT_TITLE[event], body: `${label}${detail ? ` · ${detail}` : ''}` };
}
