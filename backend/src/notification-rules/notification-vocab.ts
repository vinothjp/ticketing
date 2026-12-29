/**
 * Fixed vocabulary of the Email Configuration screen. Not an option list: the
 * ticket notifications (`TicketsService.fireEvent`) branch on these keys.
 * Mirrored in `frontend/src/pages/email-config/notificationMeta.ts`.
 */
export const TICKET_EVENTS = [
  'TICKET_CREATED',
  'TICKET_ASSIGNED',
  'TICKET_REASSIGNED',
  'TICKET_ACCEPTED',
  'INFO_REQUESTED',
  'REQUESTER_RESPONDED',
  'TICKET_IN_PROGRESS',
  'TICKET_RESOLVED',
  'TICKET_REOPENED',
  'TICKET_CLOSED',
  'SLA_BREACHED',
  'TICKET_ESCALATED',
  // Ticket tasks (client request): a task given to someone, and a task raised
  // for technical assistance (the Add task tick). Added in rules version 2.
  'TASK_ASSIGNED',
  'TECHNICAL_ASSISTANCE_REQUESTED',
] as const;
/** A ticket event — what `TicketsService.fireEvent` sends. */
export type NotificationEvent = (typeof TICKET_EVENTS)[number];

/**
 * Change Request events (client request — nothing in the CR flow names a
 * recipient; `CrNotifyService` reads these rows). Added in rules version 3.
 */
export const CR_EVENTS = [
  'CR_RAISED',            // a customer raised a CR
  'CR_CREATED',           // an Admin created a CR for a customer (v4)
  'CR_CHARGE_SENT',       // reviewed as commercial: the charge goes to the customer (v4, split from CR_REVIEWED)
  'CR_CHARGE_RESENT',     // the charge sent again after a rejection (v4, split from CR_REVIEWED)
  'CR_REVIEWED_FREE',     // reviewed as free (v4, split from CR_REVIEWED)
  'CR_FSD_AGENT_ASSIGNED', // the FSD approval agent was named at Submission (v5)
  'CR_AGENT_ASSIGNED',    // the functional agent was picked (Commercial, or a Free change's Planning)
  'CR_CHARGE_ACCEPTED',   // the customer accepted that it is chargeable
  'CR_CHARGE_REJECTED',   // (v4, split from CR_APPROVAL_REJECTED)
  'CR_FSD_SENT',          // the FSD went to the customer for approval
  'CR_FSD_APPROVED',
  'CR_FSD_REJECTED',      // (v4, split from CR_APPROVAL_REJECTED)
  'CR_QUOTE_SENT',        // the commercial amount went to the customer
  'CR_QUOTE_APPROVED',
  'CR_QUOTE_REJECTED',    // (v4, split from CR_APPROVAL_REJECTED)
  'CR_MESSAGE_POSTED',    // a chat message
  'CR_TASK_ASSIGNED',     // an implementation task given to someone
  'CR_UAT_STARTED',       // the customer kicked off UAT (v4)
  'CR_UAT_CLOSED',        // the customer closed UAT (v4)
  'CR_DEFECT_RAISED',     // the customer raised a UAT defect (v4)
  'CR_DEFECT_ASSIGNED',   // a UAT defect given to someone (v4)
  'CR_REVIEW_SUBMITTED',  // the customer wrote their review (v4)
  'CR_CLOSED',            // the review acknowledged — the CR closed (v4)
] as const;
export type CrNotificationEvent = (typeof CR_EVENTS)[number];

/**
 * Ticketing Bug Reporting events (client request — nothing in the bug flow
 * names a recipient; `BugNotifyService` reads these rows). Added in rules version 7.
 */
export const BUG_EVENTS = [
  'BUG_REPORTED',     // a staff member reported a bug
  'BUG_IN_PROGRESS',  // the developer started on it
  'BUG_FIXED',        // the developer marked it Fixed — the reporter is asked to close it
  'BUG_CLOSED',       // the reporter (or an Admin) closed it
  'BUG_REOPENED',     // the reporter (or an Admin) reopened it, with a reason
  'BUG_COMMENTED',    // a Conversation message on the bug
] as const;
export type BugNotificationEvent = (typeof BUG_EVENTS)[number];

/**
 * Leave & Permission events (client request — one event each for leave and
 * permission alike; `LeaveNotifyService` reads these rows). Added in rules version 8.
 */
export const LEAVE_EVENTS = [
  'LEAVE_REQUESTED',  // an employee asked for leave or permission — to whoever may approve it
  'LEAVE_APPROVED',   // the request was approved — to the employee
  'LEAVE_REJECTED',   // the request was rejected — to the employee
  'LEAVE_CANCELLED',  // the request was cancelled (by the employee, or an Admin)
  'LEAVE_RECORDED',   // an Admin recorded one for the employee as already approved (v9)
  'LEAVE_CANCEL_REQUESTED', // the employee asked to cancel an approved one (v10)
  'LEAVE_CANCEL_APPROVED',  // that cancellation was approved — the request is cancelled (v10)
  'LEAVE_CANCEL_REJECTED',  // that cancellation was rejected — the request stays approved (v10)
] as const;
export type LeaveNotificationEvent = (typeof LEAVE_EVENTS)[number];
export type AnyNotificationEvent = NotificationEvent | CrNotificationEvent | BugNotificationEvent | LeaveNotificationEvent;

export const NOTIFICATION_EVENTS: readonly AnyNotificationEvent[] = [...TICKET_EVENTS, ...CR_EVENTS, ...BUG_EVENTS, ...LEAVE_EVENTS];

export const NOTIFICATION_RECIPIENTS = [
  'REQUESTOR',
  'ASSIGNED_AGENT',
  'NEW_ASSIGNED_AGENT',
  'PREVIOUS_AGENT',
  'HELPDESK_EMAIL',
  'PROJECT_MANAGER',
  'CLIENT_ADMIN',
  'TENANT_ADMINS',
  // Whoever a ticket task is assigned to — named only by the task events.
  'TASK_ASSIGNEE',
  // The Organization screen's technical lead for the ticket's product line
  // (Business One, or S/4HANA by the client's deployment model).
  'TECHNICAL_LEAD',
  // A change request's functional agent — named only by the CR events.
  'FUNCTIONAL_AGENT',
  // A change request's FSD approval agent (Submission + Planning) — CR events only.
  'FSD_AGENT',
  // Whoever a UAT defect is assigned to — named only by CR_DEFECT_ASSIGNED.
  'DEFECT_ASSIGNEE',
  // The Organization screen's developer — every bug report goes to them. Bug events only.
  'DEVELOPER',
  // Whoever reported a bug. Bug events only.
  'BUG_REPORTER',
  // Whoever may approve a leave / permission request (its manager line, else the Admins). Leave events only.
  'LEAVE_APPROVER',
  // The employee a leave / permission request is for. Leave events only.
  'LEAVE_EMPLOYEE',
] as const;
export type NotificationRecipient = (typeof NOTIFICATION_RECIPIENTS)[number];

/**
 * An address, not a user: in a row that ticks Bell it still gets the email
 * only, while everyone else in the row gets both.
 */
export const EMAIL_ONLY_RECIPIENTS: readonly string[] = ['HELPDESK_EMAIL'];

export interface NotificationRuleInput {
  event: string;
  recipients: string[];
  email: boolean;
  bell: boolean;
}

const row = (event: AnyNotificationEvent, recipients: NotificationRecipient[], email: boolean, bell: boolean) =>
  ({ event, recipients, email, bell }) as NotificationRuleInput;

/**
 * A tenant's starting matrix: the team lead's confirmed list, plus every
 * notice the ticket flow sent before the screen drove it (Admins' and the
 * project manager's bells, the client admin's copies, the helpdesk CC on every
 * ticket email), so nobody went quiet when it took over. An event may take
 * several rows — that is how one recipient gets a bell only while another gets
 * both.
 */
export const DEFAULT_RULES: NotificationRuleInput[] = [
  row('TICKET_CREATED', ['REQUESTOR', 'HELPDESK_EMAIL'], true, true),
  row('TICKET_CREATED', ['ASSIGNED_AGENT'], true, false),
  row('TICKET_CREATED', ['TENANT_ADMINS', 'PROJECT_MANAGER'], false, true),
  row('TICKET_ASSIGNED', ['ASSIGNED_AGENT', 'TENANT_ADMINS', 'HELPDESK_EMAIL'], true, true),
  row('TICKET_ASSIGNED', ['PROJECT_MANAGER'], false, true),
  row('TICKET_REASSIGNED', ['NEW_ASSIGNED_AGENT', 'REQUESTOR', 'CLIENT_ADMIN', 'TENANT_ADMINS', 'HELPDESK_EMAIL'], true, true),
  row('TICKET_REASSIGNED', ['PREVIOUS_AGENT', 'PROJECT_MANAGER'], false, true),
  row('TICKET_ACCEPTED', ['REQUESTOR', 'CLIENT_ADMIN', 'HELPDESK_EMAIL'], true, true),
  row('INFO_REQUESTED', ['REQUESTOR', 'HELPDESK_EMAIL'], true, true),
  row('REQUESTER_RESPONDED', ['ASSIGNED_AGENT', 'HELPDESK_EMAIL'], true, false),
  row('TICKET_IN_PROGRESS', ['REQUESTOR', 'HELPDESK_EMAIL'], true, false),
  row('TICKET_RESOLVED', ['REQUESTOR', 'HELPDESK_EMAIL'], true, true),
  row('TICKET_RESOLVED', ['CLIENT_ADMIN', 'PROJECT_MANAGER'], false, true),
  row('TICKET_REOPENED', ['ASSIGNED_AGENT', 'HELPDESK_EMAIL'], true, true),
  row('TICKET_REOPENED', ['TENANT_ADMINS', 'PROJECT_MANAGER'], false, true),
  row('TICKET_CLOSED', ['REQUESTOR', 'ASSIGNED_AGENT', 'HELPDESK_EMAIL'], true, true),
  row('TICKET_CLOSED', ['CLIENT_ADMIN', 'PROJECT_MANAGER'], false, true),
  row('SLA_BREACHED', ['ASSIGNED_AGENT', 'HELPDESK_EMAIL'], true, true),
  row('TICKET_ESCALATED', ['PROJECT_MANAGER', 'HELPDESK_EMAIL'], true, true),
  row('TASK_ASSIGNED', ['TASK_ASSIGNEE'], true, true),
  row('TECHNICAL_ASSISTANCE_REQUESTED', ['TECHNICAL_LEAD'], true, true),
  row('CR_RAISED', ['TENANT_ADMINS'], true, true),
  row('CR_CREATED', ['CLIENT_ADMIN'], true, true),
  row('CR_CHARGE_SENT', ['REQUESTOR', 'CLIENT_ADMIN'], true, true),
  row('CR_CHARGE_RESENT', ['REQUESTOR', 'CLIENT_ADMIN'], true, true),
  row('CR_REVIEWED_FREE', ['REQUESTOR', 'CLIENT_ADMIN'], true, true),
  row('CR_FSD_AGENT_ASSIGNED', ['FSD_AGENT'], true, true),
  row('CR_AGENT_ASSIGNED', ['FUNCTIONAL_AGENT'], true, true),
  row('CR_CHARGE_ACCEPTED', ['TENANT_ADMINS'], true, true),
  row('CR_CHARGE_ACCEPTED', ['FUNCTIONAL_AGENT'], false, true),
  row('CR_CHARGE_REJECTED', ['TENANT_ADMINS', 'FUNCTIONAL_AGENT'], true, true),
  row('CR_FSD_SENT', ['CLIENT_ADMIN'], true, true),
  row('CR_FSD_APPROVED', ['TENANT_ADMINS', 'FUNCTIONAL_AGENT'], true, true),
  row('CR_FSD_APPROVED', ['FSD_AGENT'], true, true),
  row('CR_FSD_REJECTED', ['TENANT_ADMINS', 'FUNCTIONAL_AGENT'], true, true),
  row('CR_FSD_REJECTED', ['FSD_AGENT'], true, true),
  row('CR_QUOTE_SENT', ['CLIENT_ADMIN'], true, true),
  row('CR_QUOTE_APPROVED', ['TENANT_ADMINS', 'FUNCTIONAL_AGENT'], true, true),
  row('CR_QUOTE_REJECTED', ['TENANT_ADMINS', 'FUNCTIONAL_AGENT'], true, true),
  row('CR_MESSAGE_POSTED', ['FUNCTIONAL_AGENT', 'CLIENT_ADMIN', 'TENANT_ADMINS'], false, true),
  row('CR_MESSAGE_POSTED', ['FSD_AGENT'], false, true),
  row('CR_TASK_ASSIGNED', ['TASK_ASSIGNEE'], true, true),
  row('CR_UAT_STARTED', ['FUNCTIONAL_AGENT', 'TENANT_ADMINS'], true, true),
  row('CR_UAT_CLOSED', ['FUNCTIONAL_AGENT', 'TENANT_ADMINS'], true, true),
  row('CR_DEFECT_RAISED', ['FUNCTIONAL_AGENT', 'TENANT_ADMINS'], true, true),
  row('CR_DEFECT_ASSIGNED', ['DEFECT_ASSIGNEE'], true, true),
  row('CR_REVIEW_SUBMITTED', ['FUNCTIONAL_AGENT', 'TENANT_ADMINS'], true, true),
  row('CR_CLOSED', ['CLIENT_ADMIN', 'FUNCTIONAL_AGENT'], true, true),
  // Bug reports (client request): the developer and the reporter are emailed,
  // the Admins only belled.
  row('BUG_REPORTED', ['DEVELOPER'], true, true),
  row('BUG_REPORTED', ['TENANT_ADMINS'], false, true),
  row('BUG_IN_PROGRESS', ['BUG_REPORTER'], true, true),
  row('BUG_FIXED', ['BUG_REPORTER'], true, true),
  row('BUG_FIXED', ['TENANT_ADMINS'], false, true),
  row('BUG_CLOSED', ['DEVELOPER'], true, true),
  row('BUG_CLOSED', ['TENANT_ADMINS'], false, true),
  row('BUG_REOPENED', ['DEVELOPER'], true, true),
  row('BUG_REOPENED', ['TENANT_ADMINS'], false, true),
  row('BUG_COMMENTED', ['DEVELOPER', 'BUG_REPORTER'], false, true),
  // Leave & Permission (client request): the approver is emailed the request and
  // the employee the approval; a rejection and a cancellation are bells only.
  row('LEAVE_REQUESTED', ['LEAVE_APPROVER'], true, true),
  row('LEAVE_APPROVED', ['LEAVE_EMPLOYEE'], true, true),
  row('LEAVE_REJECTED', ['LEAVE_EMPLOYEE'], false, true),
  row('LEAVE_CANCELLED', ['LEAVE_APPROVER', 'LEAVE_EMPLOYEE'], false, true),
  row('LEAVE_RECORDED', ['LEAVE_EMPLOYEE'], false, true),
  // A cancellation request: the reporting manager and the Admins are belled (client request).
  row('LEAVE_CANCEL_REQUESTED', ['TENANT_ADMINS', 'LEAVE_APPROVER'], false, true),
  row('LEAVE_CANCEL_APPROVED', ['LEAVE_EMPLOYEE'], false, true),
  row('LEAVE_CANCEL_REJECTED', ['LEAVE_EMPLOYEE'], false, true),
];

/**
 * The rules version a tenant is on (`Client.notificationRulesVersion`). A
 * tenant seeded before an event existed gets that event's default rows once,
 * when its version is below the one the event arrived in — never again, so an
 * admin who deletes them afterwards is not overridden.
 */
export const NOTIFICATION_RULES_VERSION = 11;

/**
 * The starred recipient per event out of the box (client request): one email,
 * this recipient in To, everyone else emailed on CC. A tenant gets these when
 * seeded, and an existing one once on the upgrade to `STARS_ADDED_IN` — only
 * for an event it has no star on yet, and only where its rows email that
 * recipient. Changed on the screen afterwards, they stay as the admin left them.
 * Mirrored in `frontend/src/pages/email-config/notificationMeta.ts`.
 */
export const STARS_ADDED_IN = 11;
export const DEFAULT_MAIN_RECIPIENTS: Partial<Record<AnyNotificationEvent, NotificationRecipient>> = {
  // Tickets: the person who acts on it next, else the client it is about.
  TICKET_CREATED: 'ASSIGNED_AGENT',
  TICKET_ASSIGNED: 'ASSIGNED_AGENT',
  TICKET_REASSIGNED: 'NEW_ASSIGNED_AGENT',
  TICKET_ACCEPTED: 'REQUESTOR',
  INFO_REQUESTED: 'REQUESTOR',
  REQUESTER_RESPONDED: 'ASSIGNED_AGENT',
  TICKET_IN_PROGRESS: 'REQUESTOR',
  TICKET_RESOLVED: 'REQUESTOR',
  TICKET_REOPENED: 'ASSIGNED_AGENT',
  TICKET_CLOSED: 'REQUESTOR',
  SLA_BREACHED: 'ASSIGNED_AGENT',
  TICKET_ESCALATED: 'PROJECT_MANAGER',
  TASK_ASSIGNED: 'TASK_ASSIGNEE',
  TECHNICAL_ASSISTANCE_REQUESTED: 'TECHNICAL_LEAD',
  // Change Requests: whoever has to decide or act.
  CR_RAISED: 'TENANT_ADMINS',
  CR_CREATED: 'CLIENT_ADMIN',
  CR_CHARGE_SENT: 'CLIENT_ADMIN',
  CR_CHARGE_RESENT: 'CLIENT_ADMIN',
  CR_REVIEWED_FREE: 'CLIENT_ADMIN',
  CR_FSD_AGENT_ASSIGNED: 'FSD_AGENT',
  CR_AGENT_ASSIGNED: 'FUNCTIONAL_AGENT',
  CR_CHARGE_ACCEPTED: 'TENANT_ADMINS',
  CR_CHARGE_REJECTED: 'TENANT_ADMINS',
  CR_FSD_SENT: 'CLIENT_ADMIN',
  CR_FSD_APPROVED: 'FSD_AGENT',
  CR_FSD_REJECTED: 'FSD_AGENT',
  CR_QUOTE_SENT: 'CLIENT_ADMIN',
  CR_QUOTE_APPROVED: 'TENANT_ADMINS',
  CR_QUOTE_REJECTED: 'TENANT_ADMINS',
  CR_MESSAGE_POSTED: 'FUNCTIONAL_AGENT',
  CR_TASK_ASSIGNED: 'TASK_ASSIGNEE',
  CR_UAT_STARTED: 'FUNCTIONAL_AGENT',
  CR_UAT_CLOSED: 'FUNCTIONAL_AGENT',
  CR_DEFECT_RAISED: 'FUNCTIONAL_AGENT',
  CR_DEFECT_ASSIGNED: 'DEFECT_ASSIGNEE',
  CR_REVIEW_SUBMITTED: 'FUNCTIONAL_AGENT',
  CR_CLOSED: 'CLIENT_ADMIN',
  // Bug reports
  BUG_REPORTED: 'DEVELOPER',
  BUG_IN_PROGRESS: 'BUG_REPORTER',
  BUG_FIXED: 'BUG_REPORTER',
  BUG_CLOSED: 'DEVELOPER',
  BUG_REOPENED: 'DEVELOPER',
  BUG_COMMENTED: 'DEVELOPER',
  // Leave & Permission
  LEAVE_REQUESTED: 'LEAVE_APPROVER',
  LEAVE_APPROVED: 'LEAVE_EMPLOYEE',
  LEAVE_REJECTED: 'LEAVE_EMPLOYEE',
  LEAVE_CANCELLED: 'LEAVE_EMPLOYEE',
  LEAVE_RECORDED: 'LEAVE_EMPLOYEE',
  LEAVE_CANCEL_REQUESTED: 'LEAVE_APPROVER',
  LEAVE_CANCEL_APPROVED: 'LEAVE_EMPLOYEE',
  LEAVE_CANCEL_REJECTED: 'LEAVE_EMPLOYEE',
};

/** The default stars that fit a tenant's rows: on an event they email that recipient on. */
export function starsFor(rules: { event: string; recipients: string[]; email: boolean }[], have: Record<string, string> = {}) {
  const out: Record<string, string> = { ...have };
  for (const [event, who] of Object.entries(DEFAULT_MAIN_RECIPIENTS)) {
    if (out[event] || !who) continue;
    if (rules.some((r) => r.event === event && r.email && r.recipients.includes(who))) out[event] = who;
  }
  return out;
}
export const EVENTS_ADDED_IN: Record<number, AnyNotificationEvent[]> = {
  2: ['TASK_ASSIGNED', 'TECHNICAL_ASSISTANCE_REQUESTED'],
  3: [...CR_EVENTS],
  4: ['CR_CREATED', 'CR_UAT_STARTED', 'CR_UAT_CLOSED', 'CR_DEFECT_RAISED', 'CR_DEFECT_ASSIGNED', 'CR_REVIEW_SUBMITTED', 'CR_CLOSED'],
  5: ['CR_FSD_AGENT_ASSIGNED'],
  7: [...BUG_EVENTS],
  8: ['LEAVE_REQUESTED', 'LEAVE_APPROVED', 'LEAVE_REJECTED', 'LEAVE_CANCELLED'],
  9: ['LEAVE_RECORDED'],
  10: ['LEAVE_CANCEL_REQUESTED', 'LEAVE_CANCEL_APPROVED', 'LEAVE_CANCEL_REJECTED'],
};

/**
 * Default rows added to events a tenant already has (a new recipient on an
 * old event), once, on the same version upgrade — beside the tenant's own rows,
 * which are left alone. v5: the FSD approval agent hears of the FSD decisions.
 */
export const ROWS_ADDED_IN: Record<number, NotificationRuleInput[]> = {
  5: DEFAULT_RULES.filter((r) => r.recipients.includes('FSD_AGENT') && (r.event === 'CR_FSD_APPROVED' || r.event === 'CR_FSD_REJECTED')),
  // v6: the FSD agent keeps the chat for the whole CR (client request), so they hear of it.
  6: DEFAULT_RULES.filter((r) => r.recipients.includes('FSD_AGENT') && r.event === 'CR_MESSAGE_POSTED'),
};

/**
 * Events split into several (client request — one email template each). A
 * tenant upgrading past the version gets each of its rows for the old event
 * copied onto every new one — its own choices, not the defaults — and the old
 * rows dropped. The old keys are kept only here.
 */
export const EVENTS_SPLIT_IN: Record<number, Record<string, AnyNotificationEvent[]>> = {
  4: {
    CR_REVIEWED: ['CR_CHARGE_SENT', 'CR_CHARGE_RESENT', 'CR_REVIEWED_FREE'],
    CR_APPROVAL_REJECTED: ['CR_CHARGE_REJECTED', 'CR_FSD_REJECTED', 'CR_QUOTE_REJECTED'],
  },
};
