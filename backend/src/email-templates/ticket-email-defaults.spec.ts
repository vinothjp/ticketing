import { EmailTemplatesService } from './email-templates.service';
import { renderTicketEmail, renderTicketTemplate, ticketSubject, TICKET_STATUS, type TicketEmailContent, type TicketEmailFacts } from '../tickets/ticket-email';

/**
 * The ticket email templates' defaults must send exactly what the app sent
 * before templates existed (client request: the app is live). Each case below
 * is the old wording, copied from the code it replaced, rendered the old way;
 * the same email built from the default template must come out identical —
 * subject, HTML and text.
 */

const svc = new EmailTemplatesService(null as never, null as never);

const facts: TicketEmailFacts = {
  ticketId: 't1', ticketNumber: 'TCK-000042', subject: 'Invoice posting fails', category: 'Application', subCategory: 'Posting',
  client: 'Initech Inc', product: 'SAP Business One', priority: 'High', status: 'In Progress', createdDate: '05/12/2026 10:30 IST',
  requestedBy: 'Priya Sharma', department: 'Finance', assignedAgent: 'Sara Iqbal', assignedTeam: 'SAP B1 · Finance · Functional',
  dueDate: '06/12/2026 10:30 IST', resolvedDate: '05/12/2026 16:00 IST', closedDate: '08/12/2026 16:00 IST',
  description: 'Posting an invoice shows an error.', resolution: 'Opened the posting period.', orgName: 'Acme Corp',
  portalUrl: 'https://portal.example.com',
};
const noAgent: TicketEmailFacts = { ...facts, assignedAgent: null, client: null };

interface Case {
  name: string;
  event: string;
  recipient: string;
  variant?: string;
  legacy: { tag: string; content: TicketEmailContent };
  vars?: Record<string, string | null>;
  extraFacts?: Record<string, string | null>;
  linkQuery?: string;
  f?: TicketEmailFacts;
}

// ---- the old wording, as the code had it ----
const created = (lead: string): TicketEmailContent => ({
  intro: `${lead}\nOur support team will review your request and take the necessary action.`,
  fields: ['number', 'subject', 'category', 'priority', 'status', 'createdDate', 'department'],
  outro: 'You can track the status of your request and add additional comments through the ticketing portal.',
  thanks: 'Thank you for contacting the Support Team.',
  signOff: 'Regards',
});
const forStaff: TicketEmailContent = {
  intro: 'A new support ticket has been raised.',
  fields: ['number', 'subject', 'requestedBy', 'client', 'department', 'category', 'priority', 'assignedTeam', 'dueDate'],
  linkLabel: 'View Ticket',
};
const assigned: TicketEmailContent = {
  intro: 'A support ticket has been assigned to you.\nPlease review the ticket details and take the necessary action within the defined SLA.',
  fields: ['number', 'subject', 'requestedBy', 'client', 'department', 'category', 'priority', 'assignedTeam', 'dueDate'],
  outro: 'Please acknowledge and begin working on the ticket.',
  linkLabel: 'View Assigned Ticket',
};
const accepted: TicketEmailContent = {
  intro: 'Your support request has been reviewed and accepted by our support team.\nThe ticket is now assigned to the responsible support personnel for further action.',
  fields: ['number', 'subject', 'category', 'priority', 'status', 'assignedTeam', 'assignedAgent', { key: 'dueDate', label: 'Expected SLA Due Date' }],
  outro: 'Our team will keep you informed about further progress.',
  thanks: 'Thank you for your patience.',
};
const reassigned = (previous: string, next: string): TicketEmailContent => ({
  intro: 'The following support ticket has been reassigned to you.\nPlease review the ticket history, previous comments and actions before proceeding.',
  fields: ['number', 'subject', 'requestedBy', 'client', 'category', 'priority', ['Previous Assigned Agent', previous], ['New Assigned Agent', next], 'assignedTeam', 'dueDate'],
  outro: 'Please take ownership and proceed with the necessary action.',
});
const closedForAgents = (intro: string): TicketEmailContent => ({
  intro, fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'resolvedDate', 'closedDate'],
});
const closed: TicketEmailContent = {
  intro: 'Your support ticket has been successfully closed.\nThank you for confirming the resolution or for allowing the ticket to be closed in accordance with our support policy.',
  fields: ['number', 'subject', 'category', 'priority', 'status', 'assignedAgent', 'createdDate', 'closedDate'],
  resolution: 'Final Resolution',
  outro: 'If you experience the same issue again, please raise a new support ticket through the portal and refer to this ticket number where relevant.',
  linkLabel: 'View Closed Ticket',
  thanks: 'Thank you for using our Support Desk.',
};
const ticketRows = ['number', 'subject', 'requestedBy', 'client', 'product', 'priority', 'status', 'assignedAgent'] as const;
const taskRows: [string, string][] = [['Task', 'T-001 — Check the job'], ['Task Assignee', 'Sara Iqbal'], ['Task Details', 'Look at the log.']];
const taskFacts = { task: 'T-001 — Check the job', taskAssignee: 'Sara Iqbal', taskDetails: 'Look at the log.' };
const slaRows = (breachedOn: string, delay: string) => [['SLA Breach Date', breachedOn], ['Delay Duration', delay]] as [string, string][];

const AUTO = 'The following ticket was resolved more than 3 day(s) ago and the client did not acknowledge the resolution.\nIt has therefore been closed automatically in accordance with the support policy.';
const ACK = 'The client has acknowledged the resolution of the following ticket, and it has now been closed.\nThank you for your work on it.';

const cases: Case[] = [
  { name: 'created / client / raised', event: 'TICKET_CREATED', recipient: 'REQUESTOR', variant: 'raised', legacy: { tag: 'Created', content: created('Your support request has been successfully registered in our service desk.') } },
  { name: 'created / client / approved', event: 'TICKET_CREATED', recipient: 'CLIENT_ADMIN', variant: 'approved', legacy: { tag: 'Created', content: created('Your support request has been approved and registered in our service desk.') } },
  { name: 'created / client / company approved', event: 'TICKET_CREATED', recipient: 'REQUESTOR', variant: 'companyApproved', vars: { approverName: 'Ivan Petrov' }, legacy: { tag: 'Created', content: created('Ivan Petrov has approved your request, and it has been successfully registered in our service desk.') } },
  { name: 'created / client / company approved, no name', event: 'TICKET_CREATED', recipient: 'REQUESTOR', variant: 'companyApproved', vars: { approverName: null }, legacy: { tag: 'Created', content: created('Your company admin has approved your request, and it has been successfully registered in our service desk.') } },
  { name: 'created / agent', event: 'TICKET_CREATED', recipient: 'ASSIGNED_AGENT', variant: 'raised', legacy: { tag: 'Created', content: forStaff } },
  { name: 'created / admins', event: 'TICKET_CREATED', recipient: 'TENANT_ADMINS', variant: 'approved', legacy: { tag: 'Created', content: forStaff } },
  { name: 'created / helpdesk', event: 'TICKET_CREATED', recipient: 'HELPDESK_EMAIL', variant: 'raised', legacy: { tag: 'Created', content: created('Your support request has been successfully registered in our service desk.') } },
  { name: 'assigned / agent', event: 'TICKET_ASSIGNED', recipient: 'ASSIGNED_AGENT', legacy: { tag: 'Assigned', content: assigned } },
  {
    name: 'assigned / admins', event: 'TICKET_ASSIGNED', recipient: 'TENANT_ADMINS', vars: { to: 'Sara Iqbal' },
    legacy: { tag: 'Assigned', content: { intro: 'The following support ticket has been assigned to Sara Iqbal.', fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent', 'assignedTeam', 'dueDate'] } },
  },
  { name: 'assigned / client', event: 'TICKET_ASSIGNED', recipient: 'REQUESTOR', legacy: { tag: 'Accepted', content: accepted } },
  { name: 'accepted / client', event: 'TICKET_ACCEPTED', recipient: 'CLIENT_ADMIN', legacy: { tag: 'Accepted', content: accepted } },
  { name: 'accepted / no agent, no client', event: 'TICKET_ACCEPTED', recipient: 'REQUESTOR', f: noAgent, legacy: { tag: 'Accepted', content: accepted } },
  {
    name: 'reassigned / new agent', event: 'TICKET_REASSIGNED', recipient: 'NEW_ASSIGNED_AGENT', variant: 'handover',
    extraFacts: { previousAgent: 'Arjun Das · 99 · a@x.com', newAgent: 'Sara Iqbal · 98 · s@x.com' },
    legacy: { tag: 'Reassigned', content: reassigned('Arjun Das · 99 · a@x.com', 'Sara Iqbal · 98 · s@x.com') },
  },
  {
    name: 'reassigned / previous agent / handover', event: 'TICKET_REASSIGNED', recipient: 'PREVIOUS_AGENT', variant: 'handover', vars: { to: 'Sara Iqbal' },
    legacy: { tag: 'Reassigned', content: { intro: 'The following support ticket has been handed over from you to Sara Iqbal.', fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent'] } },
  },
  {
    name: 'reassigned / previous agent / unassigned', event: 'TICKET_REASSIGNED', recipient: 'PREVIOUS_AGENT', variant: 'unassigned',
    legacy: { tag: 'Reassigned', content: { intro: 'The following support ticket is no longer assigned to you.', fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent'] } },
  },
  {
    name: 'reassigned / client / handover', event: 'TICKET_REASSIGNED', recipient: 'REQUESTOR', variant: 'handover', vars: { to: 'Sara Iqbal' },
    legacy: { tag: 'Reassigned', content: { ...accepted, intro: 'Your support ticket has been reassigned to Sara Iqbal, who will now take it forward.\nAll previous updates and comments remain on the ticket.' } },
  },
  {
    name: 'reassigned / client / unassigned', event: 'TICKET_REASSIGNED', recipient: 'CLIENT_ADMIN', variant: 'unassigned',
    legacy: {
      tag: 'Reassigned',
      content: {
        intro: 'Your support ticket is being reassigned within our support team.\nA new agent will be assigned to it shortly.',
        fields: ['number', 'subject', 'priority', 'status'],
        outro: 'Our team will keep you informed about further progress.',
        thanks: 'Thank you for your patience.',
      },
    },
  },
  {
    name: 'reassigned / admins / handover', event: 'TICKET_REASSIGNED', recipient: 'TENANT_ADMINS', variant: 'handover', vars: { to: 'Sara Iqbal', from: 'Arjun Das' },
    legacy: {
      tag: 'Reassigned',
      content: {
        intro: 'The following support ticket has been reassigned from Arjun Das to Sara Iqbal.',
        fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', ['Previous Assigned Agent', 'Arjun Das'], 'assignedAgent', 'assignedTeam', 'dueDate'],
      },
    },
  },
  {
    name: 'reassigned / admins / unassigned', event: 'TICKET_REASSIGNED', recipient: 'TENANT_ADMINS', variant: 'unassigned', vars: { from: 'Arjun Das', to: null },
    legacy: {
      tag: 'Unassigned',
      content: {
        intro: 'The following support ticket is no longer assigned to anyone (previously Arjun Das) and needs an agent.',
        fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent', 'assignedTeam', 'dueDate'],
        outro: 'Please assign an agent to the ticket through the ticketing portal.',
      },
    },
  },
  {
    name: 'reassigned / project manager (staff) / unassigned, nobody before', event: 'TICKET_REASSIGNED', recipient: 'PROJECT_MANAGER', variant: 'unassigned', vars: { from: '', to: null },
    legacy: {
      tag: 'Unassigned',
      content: {
        intro: 'The following support ticket is no longer assigned to anyone and needs an agent.',
        fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent', 'assignedTeam', 'dueDate'],
        outro: 'Please assign an agent to the ticket through the ticketing portal.',
      },
    },
  },
  {
    name: 'info requested / client', event: 'INFO_REQUESTED', recipient: 'REQUESTOR', vars: { info: 'Send a screenshot.' }, linkQuery: '?tab=conversation',
    legacy: {
      tag: TICKET_STATUS,
      content: {
        intro: 'Our support team is reviewing your request. However, we require some additional information to proceed with the investigation.',
        fields: ['number', 'subject', 'priority', 'assignedAgent', { key: 'status', label: 'Current Status' }],
        sections: [{ title: 'Additional Information Required', body: 'Send a screenshot.' }],
        outro: 'Please provide the requested information or attach the necessary documents through the ticketing portal.\nYour response will help us resolve the issue more efficiently.',
        linkLabel: 'Respond to Ticket', linkQuery: '?tab=conversation',
      },
    },
  },
  {
    name: 'requester responded / agent', event: 'REQUESTER_RESPONDED', recipient: 'ASSIGNED_AGENT', vars: { response: 'Attached.' }, linkQuery: '?tab=conversation',
    legacy: {
      tag: 'Requestor Responded',
      content: {
        intro: 'The requestor has provided an update to the following support ticket.',
        fields: ['number', 'subject', 'requestedBy', 'client', 'department', 'priority', { key: 'status', label: 'Current Status' }],
        sections: [{ title: 'Requestor Response', body: 'Attached.' }],
        outro: "Please review the requestor's response and proceed with the necessary action.",
        linkQuery: '?tab=conversation',
      },
    },
  },
  {
    name: 'in progress / client, no latest update', event: 'TICKET_IN_PROGRESS', recipient: 'REQUESTOR', vars: { latestUpdate: null },
    legacy: {
      tag: TICKET_STATUS,
      content: {
        intro: 'We would like to inform you that our support team has started working on your request.',
        fields: ['number', 'subject', 'priority', 'status', 'assignedAgent', { key: 'assignedTeam', label: 'Support Team' }],
        sections: [{ title: 'Latest Update', body: null }],
        outro: 'Our support team is actively investigating the issue and will keep you informed of further developments.',
        linkLabel: 'Track Ticket',
      },
    },
  },
  {
    name: 'resolved / client', event: 'TICKET_RESOLVED', recipient: 'REQUESTOR',
    legacy: {
      tag: TICKET_STATUS,
      content: {
        intro: 'We are pleased to inform you that your support request has been resolved.\nPlease review the resolution details below and confirm whether the issue has been addressed satisfactorily.',
        fields: ['number', 'subject', 'priority', 'status', 'assignedAgent', 'resolvedDate'],
        resolution: 'Resolution Details',
        outro: 'If the issue persists, you may request to reopen the ticket through the ticketing portal within the permitted reopening period.\nIf no further action is required, the ticket will be closed as per the system closure policy.',
        linkLabel: 'Review Ticket',
        thanks: 'Thank you for your cooperation.',
      },
    },
  },
  {
    name: 'reopened / agent', event: 'TICKET_REOPENED', recipient: 'ASSIGNED_AGENT', vars: { reopenedBy: 'by Ravi Kumar', reason: 'Back again.' }, extraFacts: { previousStatus: 'Resolved' },
    legacy: {
      tag: TICKET_STATUS,
      content: {
        intro: 'The following ticket has been reopened by Ravi Kumar and requires further attention.',
        fields: ['number', 'subject', 'requestedBy', 'client', 'priority', ['Previous Status', 'Resolved'], { key: 'status', label: 'Current Status' }, 'assignedTeam'],
        sections: [{ title: 'Reason for Reopening', body: 'Back again.' }],
        outro: 'Please review the previous resolution and the latest comments before proceeding.',
        linkLabel: 'View Reopened Ticket',
      },
    },
  },
  {
    name: 'reopened / client', event: 'TICKET_REOPENED', recipient: 'REQUESTOR', vars: { reason: 'Back again.' },
    legacy: {
      tag: TICKET_STATUS,
      content: {
        intro: 'Your support ticket has been reopened, and our support team will continue working on it.',
        fields: ['number', 'subject', 'priority', 'status', 'assignedAgent'],
        sections: [{ title: 'Reason for Reopening', body: 'Back again.' }],
        outro: 'Our team will keep you informed about further progress.',
      },
    },
  },
  { name: 'closed / client / acknowledged', event: 'TICKET_CLOSED', recipient: 'REQUESTOR', variant: 'acknowledged', legacy: { tag: TICKET_STATUS, content: closed } },
  { name: 'closed / client / auto', event: 'TICKET_CLOSED', recipient: 'REQUESTOR', variant: 'auto', legacy: { tag: TICKET_STATUS, content: closed } },
  { name: 'closed / agent / acknowledged', event: 'TICKET_CLOSED', recipient: 'ASSIGNED_AGENT', variant: 'acknowledged', legacy: { tag: TICKET_STATUS, content: closedForAgents(ACK) } },
  { name: 'closed / agent / auto', event: 'TICKET_CLOSED', recipient: 'ASSIGNED_AGENT', variant: 'auto', vars: { days: '3' }, legacy: { tag: TICKET_STATUS, content: closedForAgents(AUTO) } },
  { name: 'closed / admins / staff', event: 'TICKET_CLOSED', recipient: 'TENANT_ADMINS', variant: 'staff', legacy: { tag: TICKET_STATUS, content: closedForAgents('The following ticket has been closed.') } },
  {
    name: 'SLA breached / agent / escalated', event: 'SLA_BREACHED', recipient: 'ASSIGNED_AGENT', vars: { remarks: 'Working on it.', escalatedTo: 'Meera Pillai' },
    extraFacts: { slaBreachDate: '06/12/2026 10:30 IST', delayDuration: '5 hours' },
    legacy: {
      tag: 'SLA Breached',
      content: {
        intro: 'This is to notify you that the following support ticket assigned to you has breached its defined Service Level Agreement (SLA).\nImmediate attention is required to review the delay and ensure appropriate action is taken.',
        fields: ['number', 'subject', 'requestedBy', 'client', 'category', 'priority', { key: 'status', label: 'Current Status' }, 'assignedAgent', { key: 'assignedTeam', label: 'Support Team' }, 'dueDate', ...slaRows('06/12/2026 10:30 IST', '5 hours')],
        sections: [{ title: 'Current Ticket Remarks', body: 'Working on it.' }],
        outro: 'Please review the ticket and take the necessary corrective action. The ticket has also been escalated to Meera Pillai.',
        linkLabel: 'View Breached Ticket',
      },
    },
  },
  {
    name: 'SLA breached / agent / not escalated, no remarks', event: 'SLA_BREACHED', recipient: 'ASSIGNED_AGENT', vars: { remarks: null, escalatedTo: null },
    extraFacts: { slaBreachDate: '06/12/2026 10:30 IST', delayDuration: '5 hours' },
    legacy: {
      tag: 'SLA Breached',
      content: {
        intro: 'This is to notify you that the following support ticket assigned to you has breached its defined Service Level Agreement (SLA).\nImmediate attention is required to review the delay and ensure appropriate action is taken.',
        fields: ['number', 'subject', 'requestedBy', 'client', 'category', 'priority', { key: 'status', label: 'Current Status' }, 'assignedAgent', { key: 'assignedTeam', label: 'Support Team' }, 'dueDate', ...slaRows('06/12/2026 10:30 IST', '5 hours')],
        sections: [{ title: 'Current Ticket Remarks', body: 'No update has been recorded on the ticket yet.' }],
        outro: 'Please review the ticket and take the necessary corrective action.',
        linkLabel: 'View Breached Ticket',
      },
    },
  },
  {
    name: 'escalated / project manager', event: 'TICKET_ESCALATED', recipient: 'PROJECT_MANAGER', vars: { remarks: null },
    extraFacts: { slaBreachDate: '06/12/2026 10:30 IST', delayDuration: '1 day 2 hours' },
    legacy: {
      tag: 'Escalated',
      content: {
        intro: 'The following support ticket has been escalated to you and requires your attention.\nThe escalation has been raised automatically because the ticket has breached its resolution SLA.',
        fields: [
          'number', 'subject', 'requestedBy', 'client', 'department', 'category', 'priority',
          { key: 'status', label: 'Current Status' }, { key: 'assignedAgent', label: 'Current Assigned Agent' },
          { key: 'assignedTeam', label: 'Support Team' }, ['Escalation Level', 'Level 1 — Project Manager'],
          'dueDate', ...slaRows('06/12/2026 10:30 IST', '1 day 2 hours'),
        ],
        sections: [
          { title: 'Escalation Reason', body: 'The ticket was not resolved within its SLA resolution time.' },
          { title: 'Escalation Remarks', body: 'No update has been recorded on the ticket by the support team.' },
        ],
        outro: 'Please review the ticket and provide the necessary direction to ensure timely resolution.',
        linkLabel: 'View Escalated Ticket',
      },
    },
  },
  {
    name: 'task assigned / assignee / reassigned', event: 'TASK_ASSIGNED', recipient: 'TASK_ASSIGNEE', variant: 'reassigned', vars: { taskCode: 'T-001', by: 'Ravi Kumar' }, extraFacts: taskFacts, linkQuery: '?tab=tasks',
    legacy: {
      tag: 'Task Reassigned T-001',
      content: {
        intro: 'A task on the following ticket has been reassigned to you by Ravi Kumar.\nPlease review it and take the necessary action.',
        fields: [...ticketRows, ...taskRows], linkLabel: 'View Task', linkQuery: '?tab=tasks',
      },
    },
  },
  {
    name: 'task assigned / agent', event: 'TASK_ASSIGNED', recipient: 'ASSIGNED_AGENT', variant: 'assigned', vars: { taskCode: 'T-001', by: 'Ravi Kumar', to: 'Sara Iqbal' }, extraFacts: taskFacts, linkQuery: '?tab=tasks',
    legacy: {
      tag: 'Task Assigned T-001',
      content: { intro: 'A task on the following ticket has been assigned to Sara Iqbal by Ravi Kumar.', fields: [...ticketRows, ...taskRows], linkLabel: 'View Task', linkQuery: '?tab=tasks' },
    },
  },
  {
    name: 'tech assistance / task', event: 'TECHNICAL_ASSISTANCE_REQUESTED', recipient: 'TECHNICAL_LEAD', variant: 'task', vars: { taskCode: 'T-002', by: 'Ravi Kumar', to: 'nobody yet' }, extraFacts: taskFacts, linkQuery: '?tab=tasks',
    legacy: {
      tag: 'Technical Assistance T-002',
      content: {
        intro: 'Ravi Kumar has requested technical assistance on the following ticket, and the task below has been assigned to nobody yet.\nPlease review it, and either work on it yourself or assign it to a technical consultant.',
        fields: [...ticketRows, ...taskRows],
        outro: 'Open the task from the ticket\'s Tasks tab to change its assignee or log the work.',
        linkLabel: 'View Task', linkQuery: '?tab=tasks',
      },
    },
  },
  {
    name: 'tech assistance / category reopened', event: 'TECHNICAL_ASSISTANCE_REQUESTED', recipient: 'TECHNICAL_LEAD', variant: 'categoryReopened', vars: { by: 'Ravi Kumar', category: 'Basis', note: 'Still failing' }, linkQuery: '?tab=tasks',
    legacy: {
      tag: 'Technical Assistance Basis',
      content: {
        intro: 'Ravi Kumar has reopened technical assistance (Basis) on the following ticket.\nReason: Still failing\nPlease review it and raise the task for yourself or a technical team member.',
        fields: [...ticketRows], linkLabel: 'View Ticket', linkQuery: '?tab=tasks',
      },
    },
  },
  {
    name: 'tech assistance / category', event: 'TECHNICAL_ASSISTANCE_REQUESTED', recipient: 'TECHNICAL_LEAD', variant: 'category', vars: { by: 'Ravi Kumar', category: 'Basis' }, linkQuery: '?tab=tasks',
    legacy: {
      tag: 'Technical Assistance Basis',
      content: {
        intro: 'Ravi Kumar has requested technical assistance (Basis) on the following ticket.\nPlease review it and raise the task for yourself or a technical team member.',
        fields: [...ticketRows], linkLabel: 'View Ticket', linkQuery: '?tab=tasks',
      },
    },
  },
  // A recipient an Admin added that no wording was written for: the plain notice.
  {
    name: 'resolved / admins (plain notice)', event: 'TICKET_RESOLVED', recipient: 'TENANT_ADMINS',
    legacy: { tag: 'Ticket Resolved', content: { intro: 'The following support ticket has been resolved.', fields: ['number', 'subject', 'requestedBy', 'client', 'priority', 'status', 'assignedAgent', 'dueDate'] } },
  },
  {
    name: 'escalated / client (plain notice)', event: 'TICKET_ESCALATED', recipient: 'REQUESTOR',
    legacy: {
      tag: 'Ticket Escalated',
      content: {
        intro: 'This is to inform you that your support ticket has been escalated.',
        fields: ['number', 'subject', 'priority', 'status', 'assignedAgent'],
        outro: 'You can track the status of your request through the ticketing portal.',
      },
    },
  },
];

describe('ticket email template defaults reproduce the old emails', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const f = c.f ?? facts;
    const old = renderTicketEmail(f, c.legacy.content, 'Dear Reader');
    const oldSubject = ticketSubject(f, c.legacy.tag);
    const t = svc.defaultFor(c.event, c.recipient, c.variant ?? '');
    const now = renderTicketTemplate(svc, t, f, { vars: c.vars, extraFacts: c.extraFacts, linkQuery: c.linkQuery, greetName: 'Dear Reader' });
    expect(now.subject).toBe(oldSubject);
    expect(now.html).toBe(old.html);
    expect(now.text).toBe(old.text);
  });
});
