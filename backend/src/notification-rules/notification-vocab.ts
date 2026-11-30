/**
 * Fixed vocabulary of the Email Configuration screen. Not an option list: the
 * ticket notifications (`TicketsService.fireEvent`) branch on these keys.
 * Mirrored in `frontend/src/pages/email-config/notificationMeta.ts`.
 */
export const NOTIFICATION_EVENTS = [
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
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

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

const row = (event: NotificationEvent, recipients: NotificationRecipient[], email: boolean, bell: boolean) =>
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
];

/**
 * The rules version a tenant is on (`Client.notificationRulesVersion`). A
 * tenant seeded before an event existed gets that event's default rows once,
 * when its version is below the one the event arrived in — never again, so an
 * admin who deletes them afterwards is not overridden.
 */
export const NOTIFICATION_RULES_VERSION = 2;
export const EVENTS_ADDED_IN: Record<number, NotificationEvent[]> = {
  2: ['TASK_ASSIGNED', 'TECHNICAL_ASSISTANCE_REQUESTED'],
};
