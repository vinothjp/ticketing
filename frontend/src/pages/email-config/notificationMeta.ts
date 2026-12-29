/**
 * Mirror of `backend/src/notification-rules/notification-vocab.ts` — the fixed
 * events and recipients of the Email Configuration screen. Keep the two in step.
 */
export const NOTIFICATION_EVENTS: { value: string; label: string }[] = [
  { value: 'TICKET_CREATED', label: 'Ticket created' },
  { value: 'TICKET_ASSIGNED', label: 'Ticket assigned' },
  { value: 'TICKET_REASSIGNED', label: 'Ticket reassigned' },
  { value: 'TICKET_ACCEPTED', label: 'Ticket accepted' },
  { value: 'INFO_REQUESTED', label: 'Additional information requested' },
  { value: 'REQUESTER_RESPONDED', label: 'Employee responded' },
  { value: 'TICKET_IN_PROGRESS', label: 'Ticket in progress' },
  { value: 'TICKET_RESOLVED', label: 'Ticket resolved' },
  { value: 'TICKET_REOPENED', label: 'Ticket reopened' },
  { value: 'TICKET_CLOSED', label: 'Ticket closed' },
  { value: 'SLA_BREACHED', label: 'SLA breached' },
  { value: 'TICKET_ESCALATED', label: 'Ticket escalated' },
  { value: 'TASK_ASSIGNED', label: 'Task assigned (Functional)' },
  { value: 'TECHNICAL_ASSISTANCE_REQUESTED', label: 'Technical assistance requested' },
  // Change Request (client request — nothing in the CR flow names a recipient)
  { value: 'CR_RAISED', label: 'Change request raised by the customer' },
  { value: 'CR_CREATED', label: 'Change request created by an Admin' },
  { value: 'CR_CHARGE_SENT', label: 'Change request reviewed as commercial — charge sent' },
  { value: 'CR_CHARGE_RESENT', label: 'Change request charge sent again' },
  { value: 'CR_REVIEWED_FREE', label: 'Change request reviewed as free' },
  { value: 'CR_FSD_AGENT_ASSIGNED', label: 'Change request FSD approval agent assigned' },
  { value: 'CR_AGENT_ASSIGNED', label: 'Change request functional agent assigned' },
  { value: 'CR_CHARGE_ACCEPTED', label: 'Change request charge accepted' },
  { value: 'CR_CHARGE_REJECTED', label: 'Change request charge rejected' },
  { value: 'CR_FSD_SENT', label: 'Change request FSD sent for approval' },
  { value: 'CR_FSD_APPROVED', label: 'Change request FSD approved' },
  { value: 'CR_FSD_REJECTED', label: 'Change request FSD rejected' },
  { value: 'CR_QUOTE_SENT', label: 'Change request amount sent for approval' },
  { value: 'CR_QUOTE_APPROVED', label: 'Change request amount approved' },
  { value: 'CR_QUOTE_REJECTED', label: 'Change request amount rejected' },
  { value: 'CR_MESSAGE_POSTED', label: 'Change request chat message' },
  { value: 'CR_TASK_ASSIGNED', label: 'Change request task assigned' },
  { value: 'CR_UAT_STARTED', label: 'Change request UAT kicked off' },
  { value: 'CR_UAT_CLOSED', label: 'Change request UAT closed' },
  { value: 'CR_DEFECT_RAISED', label: 'Change request UAT defect raised' },
  { value: 'CR_DEFECT_ASSIGNED', label: 'Change request UAT defect assigned' },
  { value: 'CR_REVIEW_SUBMITTED', label: 'Change request review submitted' },
  { value: 'CR_CLOSED', label: 'Change request closed' },
  // Ticketing Bug Reporting (client request)
  { value: 'BUG_REPORTED', label: 'Bug reported' },
  { value: 'BUG_IN_PROGRESS', label: 'Bug in progress' },
  { value: 'BUG_FIXED', label: 'Bug fixed — reporter asked to close' },
  { value: 'BUG_CLOSED', label: 'Bug closed' },
  { value: 'BUG_REOPENED', label: 'Bug reopened' },
  { value: 'BUG_COMMENTED', label: 'Bug conversation message' },
  // Leave & Permission (client request) — one event each for leave and permission
  { value: 'LEAVE_REQUESTED', label: 'Leave / permission requested' },
  { value: 'LEAVE_APPROVED', label: 'Leave / permission approved' },
  { value: 'LEAVE_REJECTED', label: 'Leave / permission rejected' },
  { value: 'LEAVE_CANCELLED', label: 'Leave / permission cancelled' },
  { value: 'LEAVE_RECORDED', label: 'Leave / permission recorded as approved by an Admin' },
  { value: 'LEAVE_CANCEL_REQUESTED', label: 'Leave / permission cancellation requested' },
  { value: 'LEAVE_CANCEL_APPROVED', label: 'Leave / permission cancellation approved' },
  { value: 'LEAVE_CANCEL_REJECTED', label: 'Leave / permission cancellation rejected' },
];

export const NOTIFICATION_RECIPIENTS: { value: string; label: string }[] = [
  { value: 'REQUESTOR', label: 'Requestor' },
  { value: 'ASSIGNED_AGENT', label: 'Assigned agent' },
  { value: 'NEW_ASSIGNED_AGENT', label: 'New assigned agent' },
  { value: 'PREVIOUS_AGENT', label: 'Previous agent' },
  { value: 'HELPDESK_EMAIL', label: 'Helpdesk email' },
  { value: 'PROJECT_MANAGER', label: 'Project Manager' },
  { value: 'CLIENT_ADMIN', label: 'Client admin' },
  { value: 'TENANT_ADMINS', label: 'Admin' },
  { value: 'TASK_ASSIGNEE', label: 'Task assignee' },
  { value: 'TECHNICAL_LEAD', label: 'Technical lead' },
  { value: 'FUNCTIONAL_AGENT', label: 'Functional agent (change request)' },
  { value: 'FSD_AGENT', label: 'FSD approval agent (change request)' },
  { value: 'DEFECT_ASSIGNEE', label: 'Defect assignee (change request)' },
  { value: 'DEVELOPER', label: 'Developer (bug reports)' },
  { value: 'BUG_REPORTER', label: 'Bug reporter' },
  { value: 'LEAVE_APPROVER', label: 'Leave approver' },
  { value: 'LEAVE_EMPLOYEE', label: 'Employee (leave / permission)' },
];

/** An address, not a user: it can be emailed but never belled. */
export const EMAIL_ONLY_RECIPIENTS = ['HELPDESK_EMAIL'];

export interface NotificationRule {
  event: string;
  recipients: string[];
  email: boolean;
  bell: boolean;
}

const row = (event: string, recipients: string[], email: boolean, bell: boolean): NotificationRule => ({ event, recipients, email, bell });

/** A tenant's starting matrix — same as the backend's `DEFAULT_RULES` (the team lead's list plus the notices sent before). */
export const DEFAULT_RULES: NotificationRule[] = [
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
  row('LEAVE_REQUESTED', ['LEAVE_APPROVER'], true, true),
  row('LEAVE_APPROVED', ['LEAVE_EMPLOYEE'], true, true),
  row('LEAVE_REJECTED', ['LEAVE_EMPLOYEE'], false, true),
  row('LEAVE_CANCELLED', ['LEAVE_APPROVER', 'LEAVE_EMPLOYEE'], false, true),
  row('LEAVE_RECORDED', ['LEAVE_EMPLOYEE'], false, true),
  row('LEAVE_CANCEL_REQUESTED', ['TENANT_ADMINS', 'LEAVE_APPROVER'], false, true),
  row('LEAVE_CANCEL_APPROVED', ['LEAVE_EMPLOYEE'], false, true),
  row('LEAVE_CANCEL_REJECTED', ['LEAVE_EMPLOYEE'], false, true),
];

/** Which filter an event sits under on the screen. */
export type EventDomain = 'TICKET' | 'CR' | 'BUG' | 'LEAVE';
export const eventDomain = (event: string): EventDomain =>
  (event.startsWith('CR_') ? 'CR' : event.startsWith('BUG_') ? 'BUG' : event.startsWith('LEAVE_') ? 'LEAVE' : 'TICKET');

/** The starred recipient per event out of the box — mirrors the backend's `DEFAULT_MAIN_RECIPIENTS`. */
export const DEFAULT_MAIN_RECIPIENTS: Record<string, string> = {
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

/** A starred event's one email (To + CC) has one template, stored under this key. */
export const ONE_EMAIL_RECIPIENT = 'ONE_EMAIL';
export const recipientLabel = (v: string) =>
  v === ONE_EMAIL_RECIPIENT ? 'Everyone — one email (To + CC)' : NOTIFICATION_RECIPIENTS.find((r) => r.value === v)?.label ?? v;

/** One recipient of an event and how they are told. */
export interface EventTarget {
  recipient: string;
  email: boolean;
  bell: boolean;
}
/** The screen's row: one per event, each recipient with its own Email / Bell. */
export interface EventRow {
  event: string;
  targets: EventTarget[];
}

const RECIPIENT_ORDER = NOTIFICATION_RECIPIENTS.map((r) => r.value);

/** Stored rules (several per event allowed) → one row per event, in first-seen order. */
export function groupRules(rules: NotificationRule[]): EventRow[] {
  const rows: EventRow[] = [];
  for (const r of rules) {
    let row = rows.find((x) => x.event === r.event);
    if (!row) rows.push((row = { event: r.event, targets: [] }));
    for (const recipient of r.recipients) {
      const t = row.targets.find((x) => x.recipient === recipient);
      if (t) {
        t.email ||= r.email;
        t.bell ||= r.bell;
      } else {
        row.targets.push({ recipient, email: r.email, bell: r.bell });
      }
      // An address takes no bell, whatever row it was saved in.
      if (EMAIL_ONLY_RECIPIENTS.includes(recipient)) row.targets.find((x) => x.recipient === recipient)!.bell = false;
    }
  }
  return rows;
}

/**
 * One row per event → the stored shape: a rule per distinct Email/Bell pair, so
 * the backend (which merges an event's rules per person) reads it unchanged.
 * Targets ticked for nothing are dropped.
 */
export function expandRows(rows: EventRow[]): NotificationRule[] {
  const out: NotificationRule[] = [];
  for (const row of rows) {
    for (const [email, bell] of [[true, true], [true, false], [false, true]] as const) {
      const recipients = row.targets
        .filter((t) => t.email === email && t.bell === bell)
        .map((t) => t.recipient)
        .sort((a, b) => RECIPIENT_ORDER.indexOf(a) - RECIPIENT_ORDER.indexOf(b));
      if (recipients.length) out.push({ event: row.event, recipients, email, bell });
    }
  }
  return out;
}
