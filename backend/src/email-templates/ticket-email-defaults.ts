import type { EmailFieldDef, EmailFieldRef, EmailTemplateContent, PlaceholderDef } from './email-template-types';

/**
 * The built-in ticket email templates — the starting copy every organization's
 * templates begin from, and what Reset puts back. The wording is exactly what
 * the ticket flow sent before templates existed: the team lead's numbered
 * templates (1. Created … 12. Escalated) and the notices around them (client
 * request: the app is live, so nothing anyone receives may change until an
 * Admin edits a template). `ticket-email-defaults.spec.ts` holds the old
 * wording and fails if a default drifts from it. Edit templates on the Email
 * Configuration screen, not here.
 *
 * Subjects keep the client's format `<client> <ticket number> <event or status>`.
 * The descriptive blocks (Description, Resolution, Reason for Reopening…) are
 * rows of the Ticket Details table, as before.
 */

/** Every row a ticket email can show. */
export const TICKET_EMAIL_FIELDS: EmailFieldDef[] = [
  { key: 'number', label: 'Ticket Number' },
  { key: 'subject', label: 'Subject' },
  { key: 'requestedBy', label: 'Requested By' },
  { key: 'client', label: 'Client' },
  { key: 'product', label: 'Product' },
  { key: 'department', label: 'Department' },
  { key: 'category', label: 'Category' },
  { key: 'subCategory', label: 'Subcategory' },
  { key: 'priority', label: 'Priority' },
  { key: 'status', label: 'Status' },
  { key: 'assignedTeam', label: 'Assigned Team' },
  { key: 'assignedAgent', label: 'Assigned Agent' },
  { key: 'createdDate', label: 'Created Date' },
  { key: 'dueDate', label: 'SLA Due Date' },
  { key: 'resolvedDate', label: 'Resolution Date' },
  { key: 'closedDate', label: 'Closed Date' },
  { key: 'description', label: 'Description' },
  { key: 'resolution', label: 'Resolution Details' },
  // Only some events have these; elsewhere they are blank and drop out.
  { key: 'previousAgent', label: 'Previous Assigned Agent' },
  { key: 'newAgent', label: 'New Assigned Agent' },
  { key: 'previousStatus', label: 'Previous Status' },
  { key: 'slaBreachDate', label: 'SLA Breach Date' },
  { key: 'delayDuration', label: 'Delay Duration' },
  { key: 'task', label: 'Task' },
  { key: 'taskAssignee', label: 'Task Assignee' },
  { key: 'taskDetails', label: 'Task Details' },
];

export const TICKET_PLACEHOLDERS: PlaceholderDef[] = [
  { key: 'client', hint: 'The client the ticket is for (or "Internal Ticket / <provider>")' },
  { key: 'ticketNumber', hint: 'e.g. TCK-000123' },
  { key: 'subject', hint: "The ticket's subject" },
  { key: 'status', hint: "The ticket's status now" },
  { key: 'by', hint: 'Who did it (full name)' },
  { key: 'to', hint: 'The agent it went to' },
  { key: 'from', hint: 'The agent it came from' },
  { key: 'approverName', hint: 'The company admin who approved it' },
  { key: 'info', hint: 'The information asked of the requester' },
  { key: 'response', hint: "The requester's response" },
  { key: 'latestUpdate', hint: 'The latest update from the support team' },
  { key: 'remarks', hint: 'The latest remark on the ticket' },
  { key: 'reason', hint: 'The reason for reopening' },
  { key: 'reopenedBy', hint: 'How it was reopened, e.g. "by Ravi Kumar"' },
  { key: 'days', hint: 'The auto-close window, in days' },
  { key: 'delay', hint: 'How far past its SLA it is' },
  { key: 'escalatedTo', hint: 'Who the SLA breach was escalated to' },
  { key: 'taskCode', hint: 'e.g. T-001' },
  { key: 'taskTitle', hint: "The task's title" },
  { key: 'category', hint: 'The technical assistance category' },
  { key: 'note', hint: 'Why technical assistance was reopened' },
];

/** The situations an event's wording depends on. A recipient whose email is the same in all of them has one template. */
export const TICKET_VARIANTS: Record<string, { key: string; label: string }[]> = {
  TICKET_CREATED: [
    { key: 'raised', label: 'Raised' },
    { key: 'approved', label: 'Approved by an Admin' },
    { key: 'companyApproved', label: 'Approved by the company admin' },
  ],
  TICKET_REASSIGNED: [
    { key: 'handover', label: 'Handed over to another agent' },
    { key: 'unassigned', label: 'Left unassigned' },
  ],
  TICKET_CLOSED: [
    { key: 'acknowledged', label: 'Client acknowledged' },
    { key: 'auto', label: 'Closed automatically' },
    { key: 'staff', label: 'Closed by staff' },
  ],
  TASK_ASSIGNED: [
    { key: 'assigned', label: 'Assigned' },
    { key: 'reassigned', label: 'Reassigned' },
  ],
  TECHNICAL_ASSISTANCE_REQUESTED: [
    { key: 'task', label: 'Task raised' },
    { key: 'category', label: 'Category requested' },
    { key: 'categoryReopened', label: 'Category reopened' },
  ],
};

/** Where an event's link opens (a URL detail, not wording). */
export const TICKET_LINK_QUERY: Record<string, string> = {
  INFO_REQUESTED: '?tab=conversation',
  REQUESTER_RESPONDED: '?tab=conversation',
  TASK_ASSIGNED: '?tab=tasks',
  TECHNICAL_ASSISTANCE_REQUESTED: '?tab=tasks',
};

// ---- builders ----------------------------------------------------------------

const LABEL = Object.fromEntries(TICKET_EMAIL_FIELDS.map((f) => [f.key, f.label]));
type Row = string | [string, string] | { text: string; value: string };
/** A row: a fact by key, a fact under another label, or a text row. */
export const rows = (...xs: Row[]): EmailFieldRef[] => xs.map((x) =>
  typeof x === 'string' ? { key: x, label: LABEL[x] }
    : Array.isArray(x) ? { key: x[0], label: x[1] }
      : { key: 'text', label: x.text, value: x.value });
const DESCRIPTION: EmailFieldRef = { key: 'description', label: 'Description' };
export const resolution = (label: string): EmailFieldRef => ({ key: 'resolution', label });
export const text = (label: string, value: string): EmailFieldRef => ({ key: 'text', label, value });

export const subject = (tag: string) => `{{client}} {{ticketNumber}} ${tag}`;
const STATUS = subject('{{status}}');

/** One email: the Ticket Details table always ends with the description, then any extra rows. */
export const mail = (o: {
  subject: string; intro: string; fields: EmailFieldRef[]; extra?: EmailFieldRef[];
  outro?: string; linkLabel?: string; thanks?: string; signOff?: string;
}): EmailTemplateContent => ({
  subject: o.subject,
  intro: o.intro,
  tableHeading: 'Ticket Details',
  fields: [...o.fields, DESCRIPTION, ...(o.extra ?? [])],
  sections: [],
  outro: o.outro ?? null,
  thanks: o.thanks ?? null,
  signOff: o.signOff ?? null,
  linkLabel: o.linkLabel ?? 'View Ticket',
});

// ---- the team lead's templates -------------------------------------------------

export const created = (lead: string) => mail({
  subject: subject('Created'),
  intro: `${lead}\nOur support team will review your request and take the necessary action.`,
  fields: rows('number', 'subject', 'category', 'priority', 'status', 'createdDate', 'department'),
  outro: 'You can track the status of your request and add additional comments through the ticketing portal.',
  thanks: 'Thank you for contacting the Support Team.',
  signOff: 'Regards',
});
const createdForStaff = mail({
  subject: subject('Created'),
  intro: 'A new support ticket has been raised.',
  fields: rows('number', 'subject', 'requestedBy', 'client', 'department', 'category', 'priority', 'assignedTeam', 'dueDate'),
  linkLabel: 'View Ticket',
});
const assigned = mail({
  subject: subject('Assigned'),
  intro: 'A support ticket has been assigned to you.\nPlease review the ticket details and take the necessary action within the defined SLA.',
  fields: rows('number', 'subject', 'requestedBy', 'client', 'department', 'category', 'priority', 'assignedTeam', 'dueDate'),
  outro: 'Please acknowledge and begin working on the ticket.',
  linkLabel: 'View Assigned Ticket',
});
export const acceptedFields = rows('number', 'subject', 'category', 'priority', 'status', 'assignedTeam', 'assignedAgent', ['dueDate', 'Expected SLA Due Date']);
const accepted = (tag: string, intro: string) => mail({
  subject: subject(tag),
  intro,
  fields: acceptedFields,
  outro: 'Our team will keep you informed about further progress.',
  thanks: 'Thank you for your patience.',
});
const ACCEPTED_INTRO = 'Your support request has been reviewed and accepted by our support team.\nThe ticket is now assigned to the responsible support personnel for further action.';
const reassignedToNew = mail({
  subject: subject('Reassigned'),
  intro: 'The following support ticket has been reassigned to you.\nPlease review the ticket history, previous comments and actions before proceeding.',
  fields: rows('number', 'subject', 'requestedBy', 'client', 'category', 'priority', 'previousAgent', 'newAgent', 'assignedTeam', 'dueDate'),
  outro: 'Please take ownership and proceed with the necessary action.',
});
const closedForAgents = (intro: string) => mail({
  subject: STATUS,
  intro,
  fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'resolvedDate', 'closedDate'),
});
const closedForClient = mail({
  subject: STATUS,
  intro: 'Your support ticket has been successfully closed.\nThank you for confirming the resolution or for allowing the ticket to be closed in accordance with our support policy.',
  fields: rows('number', 'subject', 'category', 'priority', 'status', 'assignedAgent', 'createdDate', 'closedDate'),
  extra: [resolution('Final Resolution')],
  outro: 'If you experience the same issue again, please raise a new support ticket through the portal and refer to this ticket number where relevant.',
  linkLabel: 'View Closed Ticket',
  thanks: 'Thank you for using our Support Desk.',
});
const reopenedForAgents = mail({
  subject: STATUS,
  intro: 'The following ticket has been reopened {{reopenedBy}} and requires further attention.',
  fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', 'previousStatus', ['status', 'Current Status'], 'assignedTeam'),
  extra: [text('Reason for Reopening', '{{reason}}')],
  outro: 'Please review the previous resolution and the latest comments before proceeding.',
  linkLabel: 'View Reopened Ticket',
});
const TICKET_ROWS = ['number', 'subject', 'requestedBy', 'client', 'product', 'priority', 'status', 'assignedAgent'];
const TASK_ROWS = ['task', 'taskAssignee', 'taskDetails'];
const taskMail = (tag: string, intro: string, outro?: string) => mail({
  subject: subject(tag), intro, fields: rows(...TICKET_ROWS, ...TASK_ROWS), outro, linkLabel: 'View Task',
});
const techCategory = (intro: string) => mail({
  subject: subject('Technical Assistance {{category}}'),
  intro,
  fields: rows(...TICKET_ROWS),
  linkLabel: 'View Ticket',
});

/** Wording per variant ('' = the only one), then per recipient role or audience. */
export const TICKET_EMAIL_DEFAULTS: Record<string, Record<string, Record<string, EmailTemplateContent>>> = {
  TICKET_CREATED: {
    raised: { client: created('Your support request has been successfully registered in our service desk.'), agent: createdForStaff, staff: createdForStaff },
    approved: { client: created('Your support request has been approved and registered in our service desk.'), agent: createdForStaff, staff: createdForStaff },
    companyApproved: {
      client: created('{{approverName|Your company admin}} has approved your request, and it has been successfully registered in our service desk.'),
      agent: createdForStaff, staff: createdForStaff,
    },
  },
  TICKET_ASSIGNED: {
    '': {
      agent: assigned,
      staff: mail({
        subject: subject('Assigned'),
        intro: 'The following support ticket has been assigned to {{to}}.',
        fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent', 'assignedTeam', 'dueDate'),
      }),
      client: accepted('Accepted', ACCEPTED_INTRO),
    },
  },
  TICKET_ACCEPTED: { '': { client: accepted('Accepted', ACCEPTED_INTRO) } },
  TICKET_REASSIGNED: {
    handover: {
      NEW_ASSIGNED_AGENT: reassignedToNew,
      ASSIGNED_AGENT: reassignedToNew,
      PREVIOUS_AGENT: mail({
        subject: subject('Reassigned'),
        intro: 'The following support ticket has been handed over from you to {{to}}.',
        fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent'),
      }),
      client: accepted('Reassigned', 'Your support ticket has been reassigned to {{to}}, who will now take it forward.\nAll previous updates and comments remain on the ticket.'),
      staff: mail({
        subject: subject('Reassigned'),
        intro: 'The following support ticket has been reassigned from {{from}} to {{to}}.',
        fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', 'status', { text: 'Previous Assigned Agent', value: '{{from}}' }, 'assignedAgent', 'assignedTeam', 'dueDate'),
      }),
    },
    unassigned: {
      NEW_ASSIGNED_AGENT: reassignedToNew,
      ASSIGNED_AGENT: reassignedToNew,
      PREVIOUS_AGENT: mail({
        subject: subject('Reassigned'),
        intro: 'The following support ticket is no longer assigned to you.',
        fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent'),
      }),
      client: mail({
        subject: subject('Reassigned'),
        intro: 'Your support ticket is being reassigned within our support team.\nA new agent will be assigned to it shortly.',
        fields: rows('number', 'subject', 'priority', 'status'),
        outro: 'Our team will keep you informed about further progress.',
        thanks: 'Thank you for your patience.',
      }),
      staff: mail({
        subject: subject('Unassigned'),
        intro: 'The following support ticket is no longer assigned to anyone{{#from}} (previously {{from}}){{/from}} and needs an agent.',
        fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent', 'assignedTeam', 'dueDate'),
        outro: 'Please assign an agent to the ticket through the ticketing portal.',
      }),
    },
  },
  INFO_REQUESTED: {
    '': {
      client: mail({
        subject: STATUS,
        intro: 'Our support team is reviewing your request. However, we require some additional information to proceed with the investigation.',
        fields: rows('number', 'subject', 'priority', 'assignedAgent', ['status', 'Current Status']),
        extra: [text('Additional Information Required', '{{info}}')],
        outro: 'Please provide the requested information or attach the necessary documents through the ticketing portal.\nYour response will help us resolve the issue more efficiently.',
        linkLabel: 'Respond to Ticket',
      }),
    },
  },
  REQUESTER_RESPONDED: {
    '': {
      agent: mail({
        subject: subject('Requestor Responded'),
        intro: 'The requestor has provided an update to the following support ticket.',
        fields: rows('number', 'subject', 'requestedBy', 'client', 'department', 'priority', ['status', 'Current Status']),
        extra: [text('Requestor Response', '{{response}}')],
        outro: "Please review the requestor's response and proceed with the necessary action.",
      }),
    },
  },
  TICKET_IN_PROGRESS: {
    '': {
      client: mail({
        subject: STATUS,
        intro: 'We would like to inform you that our support team has started working on your request.',
        fields: rows('number', 'subject', 'priority', 'status', 'assignedAgent', ['assignedTeam', 'Support Team']),
        extra: [text('Latest Update', '{{latestUpdate}}')],
        outro: 'Our support team is actively investigating the issue and will keep you informed of further developments.',
        linkLabel: 'Track Ticket',
      }),
    },
  },
  TICKET_RESOLVED: {
    '': {
      client: mail({
        subject: STATUS,
        intro: 'We are pleased to inform you that your support request has been resolved.\nPlease review the resolution details below and confirm whether the issue has been addressed satisfactorily.',
        fields: rows('number', 'subject', 'priority', 'status', 'assignedAgent', 'resolvedDate'),
        extra: [resolution('Resolution Details')],
        outro: 'If the issue persists, you may request to reopen the ticket through the ticketing portal within the permitted reopening period.\nIf no further action is required, the ticket will be closed as per the system closure policy.',
        linkLabel: 'Review Ticket',
        thanks: 'Thank you for your cooperation.',
      }),
    },
  },
  TICKET_REOPENED: {
    '': {
      agent: reopenedForAgents,
      staff: reopenedForAgents,
      client: mail({
        subject: STATUS,
        intro: 'Your support ticket has been reopened, and our support team will continue working on it.',
        fields: rows('number', 'subject', 'priority', 'status', 'assignedAgent'),
        extra: [text('Reason for Reopening', '{{reason}}')],
        outro: 'Our team will keep you informed about further progress.',
      }),
    },
  },
  TICKET_CLOSED: {
    acknowledged: {
      client: closedForClient,
      agent: closedForAgents('The client has acknowledged the resolution of the following ticket, and it has now been closed.\nThank you for your work on it.'),
      staff: closedForAgents('The client has acknowledged the resolution of the following ticket, and it has now been closed.\nThank you for your work on it.'),
    },
    auto: {
      client: closedForClient,
      agent: closedForAgents('The following ticket was resolved more than {{days}} day(s) ago and the client did not acknowledge the resolution.\nIt has therefore been closed automatically in accordance with the support policy.'),
      staff: closedForAgents('The following ticket was resolved more than {{days}} day(s) ago and the client did not acknowledge the resolution.\nIt has therefore been closed automatically in accordance with the support policy.'),
    },
    staff: {
      client: closedForClient,
      agent: closedForAgents('The following ticket has been closed.'),
      staff: closedForAgents('The following ticket has been closed.'),
    },
  },
  SLA_BREACHED: {
    '': {
      agent: mail({
        subject: subject('SLA Breached'),
        intro: 'This is to notify you that the following support ticket assigned to you has breached its defined Service Level Agreement (SLA).\nImmediate attention is required to review the delay and ensure appropriate action is taken.',
        fields: rows(
          'number', 'subject', 'requestedBy', 'client', 'category', 'priority',
          ['status', 'Current Status'], 'assignedAgent', ['assignedTeam', 'Support Team'], 'dueDate', 'slaBreachDate', 'delayDuration',
        ),
        extra: [text('Current Ticket Remarks', '{{remarks|No update has been recorded on the ticket yet.}}')],
        outro: 'Please review the ticket and take the necessary corrective action.{{#escalatedTo}} The ticket has also been escalated to {{escalatedTo}}.{{/escalatedTo}}',
        linkLabel: 'View Breached Ticket',
      }),
    },
  },
  TICKET_ESCALATED: {
    '': {
      staff: mail({
        subject: subject('Escalated'),
        intro: 'The following support ticket has been escalated to you and requires your attention.\nThe escalation has been raised automatically because the ticket has breached its resolution SLA.',
        fields: rows(
          'number', 'subject', 'requestedBy', 'client', 'department', 'category', 'priority',
          ['status', 'Current Status'], ['assignedAgent', 'Current Assigned Agent'], ['assignedTeam', 'Support Team'],
          { text: 'Escalation Level', value: 'Level 1 — Project Manager' }, 'dueDate', 'slaBreachDate', 'delayDuration',
        ),
        extra: [
          text('Escalation Reason', 'The ticket was not resolved within its SLA resolution time.'),
          text('Escalation Remarks', '{{remarks|No update has been recorded on the ticket by the support team.}}'),
        ],
        outro: 'Please review the ticket and provide the necessary direction to ensure timely resolution.',
        linkLabel: 'View Escalated Ticket',
      }),
    },
  },
  TASK_ASSIGNED: {
    assigned: {
      TASK_ASSIGNEE: taskMail('Task Assigned {{taskCode}}', 'A task on the following ticket has been assigned to you by {{by}}.\nPlease review it and take the necessary action.'),
      agent: taskMail('Task Assigned {{taskCode}}', 'A task on the following ticket has been assigned to {{to}} by {{by}}.'),
    },
    reassigned: {
      TASK_ASSIGNEE: taskMail('Task Reassigned {{taskCode}}', 'A task on the following ticket has been reassigned to you by {{by}}.\nPlease review it and take the necessary action.'),
      agent: taskMail('Task Assigned {{taskCode}}', 'A task on the following ticket has been assigned to {{to}} by {{by}}.'),
    },
  },
  TECHNICAL_ASSISTANCE_REQUESTED: {
    task: {
      agent: taskMail(
        'Technical Assistance {{taskCode}}',
        '{{by}} has requested technical assistance on the following ticket, and the task below has been assigned to {{to}}.\nPlease review it, and either work on it yourself or assign it to a technical consultant.',
        "Open the task from the ticket's Tasks tab to change its assignee or log the work.",
      ),
    },
    category: {
      agent: techCategory('{{by}} has requested technical assistance ({{category}}) on the following ticket.\nPlease review it and raise the task for yourself or a technical team member.'),
    },
    categoryReopened: {
      agent: techCategory('{{by}} has reopened technical assistance ({{category}}) on the following ticket.\nReason: {{note}}\nPlease review it and raise the task for yourself or a technical team member.'),
    },
  },
};

// ---- the plain notice for a recipient no wording was written for -------------

const EVENT_TITLE: Record<string, string> = {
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
export const EVENT_PHRASE: Record<string, string> = {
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

/** The plain notice a recipient gets when an Admin adds them to an event no wording was written for. */
export function genericTicketEmail(event: string, audience: 'client' | 'agent' | 'staff'): EmailTemplateContent {
  const phrase = EVENT_PHRASE[event] ?? 'has been updated';
  return audience === 'client'
    ? mail({
        subject: subject(EVENT_TITLE[event] ?? 'Ticket Update'),
        intro: `This is to inform you that your support ticket ${phrase}.`,
        fields: rows('number', 'subject', 'priority', 'status', 'assignedAgent'),
        outro: 'You can track the status of your request through the ticketing portal.',
      })
    : mail({
        subject: subject(EVENT_TITLE[event] ?? 'Ticket Update'),
        intro: `The following support ticket ${phrase}.`,
        fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent', 'dueDate'),
      });
}
