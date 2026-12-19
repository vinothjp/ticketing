import { EmailTemplatesService } from './email-templates.service';
import { renderLetter, type LetterEmail } from '../lib/letter-email';
import { renderTicketEmail, renderTicketTemplate, ticketSubject, type TicketEmailContent, type TicketEmailFacts } from '../tickets/ticket-email';
import { OTHER_EVENTS } from './other-email-defaults';

/**
 * The "Other" email templates' defaults must send exactly what these emails
 * said before templates existed (client request: the app is live). Each case
 * is the old wording, copied from the code it replaced and rendered the old
 * way; the default template must give the identical subject, HTML and text.
 */

const svc = new EmailTemplatesService(null as never, null as never);

const facts: TicketEmailFacts = {
  ticketId: 't1', ticketNumber: 'TCK-000042', subject: 'Invoice posting fails', category: 'Application', client: 'Initech Inc',
  product: 'SAP Business One', priority: 'High', status: 'Open', createdDate: '05/12/2026 10:30 IST', requestedBy: 'Priya Sharma',
  department: 'Finance', assignedAgent: 'Sara Iqbal', assignedTeam: 'SAP B1 · Finance · Functional', dueDate: '06/12/2026 10:30 IST',
  resolvedDate: '05/12/2026 16:00 IST', closedDate: '08/12/2026 16:00 IST', description: 'Posting shows an error.',
  resolution: 'Opened the posting period.', orgName: 'Acme Corp', portalUrl: 'https://portal.example.com',
};

const created = (lead: string): TicketEmailContent => ({
  intro: `${lead}\nOur support team will review your request and take the necessary action.`,
  fields: ['number', 'subject', 'category', 'priority', 'status', 'createdDate', 'department'],
  outro: 'You can track the status of your request and add additional comments through the ticketing portal.',
  thanks: 'Thank you for contacting the Support Team.',
  signOff: 'Regards',
});
const accepted: TicketEmailContent = {
  intro: 'x',
  fields: ['number', 'subject', 'category', 'priority', 'status', 'assignedTeam', 'assignedAgent', { key: 'dueDate', label: 'Expected SLA Due Date' }],
  outro: 'Our team will keep you informed about further progress.',
  thanks: 'Thank you for your patience.',
};

interface TicketCase { name: string; event: string; variant?: string; vars?: Record<string, string | null>; tag: string; content: TicketEmailContent }
const ticketCases: TicketCase[] = [
  {
    name: 'held receipt', event: 'TICKET_HELD_RECEIPT', tag: 'Created',
    content: { ...created('Your support request has been successfully registered in our service desk.'), intro: 'Your support request has been successfully registered in our service desk.\nIt needs approval before our support team can take action, and you will be informed at each step.' },
  },
  {
    name: 'approval requested — staff raiser, forwarded', event: 'TICKET_APPROVAL_REQUESTED', tag: 'Approval Required',
    vars: { who: 'Ravi Kumar', templateName: 'Change Request', forClient: 'Initech Inc', forwardedBy: 'Ivan Petrov' },
    content: {
      intro: 'Ravi Kumar has raised the following Change Request (Initech Inc), which requires your approval. Approved by their company admin, Ivan Petrov.\nNo agent can be assigned and no work can begin on it until it is approved.',
      fields: ['number', 'subject', 'requestedBy', 'client', 'category', 'priority', 'status', 'createdDate'],
      outro: 'Please review the request under Awaiting approval on the ticket list and approve or reject it. The requester will be informed of your decision.',
      linkLabel: 'Review Request',
    },
  },
  {
    name: 'approval requested — customer raiser', event: 'TICKET_APPROVAL_REQUESTED', tag: 'Approval Required',
    vars: { who: 'Priya Sharma (Initech Inc)', templateName: 'Incident', forClient: null, forwardedBy: null },
    content: {
      intro: 'Priya Sharma (Initech Inc) has raised the following Incident, which requires your approval.\nNo agent can be assigned and no work can begin on it until it is approved.',
      fields: ['number', 'subject', 'requestedBy', 'client', 'category', 'priority', 'status', 'createdDate'],
      outro: 'Please review the request under Awaiting approval on the ticket list and approve or reject it. The requester will be informed of your decision.',
      linkLabel: 'Review Request',
    },
  },
  {
    name: 'company approval requested', event: 'TICKET_COMPANY_APPROVAL_REQUESTED', tag: 'Approval Required', vars: { who: 'Priya Sharma', templateName: 'Change Request' },
    content: {
      intro: 'Priya Sharma has raised the following Change Request, which requires your approval.\nIt will be sent to your service provider only once you approve it.',
      fields: ['number', 'subject', 'requestedBy', 'department', 'category', 'priority', 'status', 'createdDate'],
      outro: 'Please review the request under Awaiting approval on your ticket list and approve or reject it. Priya Sharma will be informed of your decision.',
      linkLabel: 'Review Request',
    },
  },
  {
    name: 'approval decided — change approved with CR', event: 'TICKET_APPROVAL_DECIDED', variant: 'changeApproved', tag: 'Change Request Approved',
    vars: { templateName: 'Change Request', company: 'Initech Inc', crNumber: 'CR-000045' },
    content: {
      intro: 'Your Change Request for Initech Inc has been reviewed and approved.\nIt is registered in Change Request as CR-000045, where its progress continues.',
      fields: ['number', 'subject', 'priority', 'status'], outro: 'You can follow the change through the ticketing portal.',
    },
  },
  {
    name: 'approval decided — change approved, no CR, no company', event: 'TICKET_APPROVAL_DECIDED', variant: 'changeApproved', tag: 'Change Request Approved',
    vars: { templateName: 'Change Request', company: null, crNumber: null },
    content: {
      intro: 'Your Change Request has been reviewed and approved.\nIts progress continues in Change Request.',
      fields: ['number', 'subject', 'priority', 'status'], outro: 'You can follow the change through the ticketing portal.',
    },
  },
  {
    name: 'approval decided — approved', event: 'TICKET_APPROVAL_DECIDED', variant: 'approved', tag: 'Approved', vars: { templateName: 'Incident', company: 'Initech Inc' },
    content: { ...accepted, intro: 'Your Incident for Initech Inc has been reviewed and accepted by our support team.\nThe ticket is now open and will be handled by the responsible support personnel; its SLA started on approval.' },
  },
  {
    name: 'approval decided — rejected', event: 'TICKET_APPROVAL_DECIDED', variant: 'rejected', tag: 'Not Approved', vars: { templateName: 'Incident', company: 'Initech Inc', reason: 'Duplicate of TCK-41' },
    content: {
      intro: 'Your Incident for Initech Inc has been reviewed and was not approved.\nNo work will be carried out on this ticket.',
      fields: ['number', 'subject', 'category', 'priority', 'status'], sections: [{ title: 'Reason', body: 'Duplicate of TCK-41' }],
      outro: 'You may raise a new request with the required changes through the ticketing portal at any time.',
    },
  },
  {
    name: 'sent to provider', event: 'TICKET_SENT_TO_PROVIDER', tag: 'Sent for Approval', vars: { approverName: null, templateName: 'Change Request' },
    content: {
      intro: 'Your company admin has approved your Change Request, and it has been sent to your service provider for approval.\nYou will be informed as soon as it is decided.',
      fields: ['number', 'subject', 'category', 'priority', 'status', 'createdDate'],
      outro: 'You can track the status of your request through the ticketing portal.', thanks: 'Thank you for your patience.',
    },
  },
  {
    name: 'rejected by company', event: 'TICKET_REJECTED_BY_COMPANY', tag: 'Not Approved', vars: { reason: 'Not needed' },
    content: {
      intro: 'Your support request has been reviewed by your company admin and was not approved.\nNo work will be carried out on this ticket.',
      fields: ['number', 'subject', 'category', 'priority', 'status', 'createdDate'], sections: [{ title: 'Reason', body: 'Not needed' }],
      outro: 'You may raise a new request with the required changes through the ticketing portal at any time.',
    },
  },
  {
    name: 'needs an agent', event: 'TICKET_NEEDS_AGENT', tag: 'Assignment Required', vars: { company: 'Initech Inc', reason: 'every consultant is at their limit' },
    content: {
      intro: "The following support ticket from Initech Inc has no agent assigned, as every consultant is at their limit.\nAs the project manager for this client's product, please assign an agent so that work can begin within the defined SLA.",
      fields: ['number', 'subject', 'requestedBy', 'client', 'product', 'category', 'priority', 'status', 'createdDate', 'dueDate'],
      outro: 'Please open the ticket, select an agent in the Assigned agent field and save. The requester will be informed once an agent is assigned.',
      linkLabel: 'Assign Ticket',
    },
  },
  {
    name: 'reopen requested', event: 'TICKET_REOPEN_REQUESTED', tag: 'Reopen Requested', vars: { who: 'Priya Sharma (Initech Inc)', reason: 'It came back' },
    content: {
      intro: 'Priya Sharma (Initech Inc) has requested to reopen the following ticket.\nThe ticket remains closed until the request is approved.',
      fields: ['number', 'subject', 'requestedBy', 'client', 'priority', { key: 'status', label: 'Current Status' }, 'assignedAgent', 'resolvedDate'],
      resolution: 'Previous Resolution', sections: [{ title: 'Reason for Reopening', body: 'It came back' }],
      outro: 'Please review the previous resolution and the reason given, then approve or reject the request under Awaiting approval on the ticket list.',
      linkLabel: 'Review Request',
    },
  },
  {
    name: 'reopen approved', event: 'TICKET_REOPEN_DECIDED', variant: 'approved', tag: 'Reopen Approved', vars: { by: 'Meera Pillai' },
    content: {
      intro: 'Your request to reopen the following ticket has been approved by Meera Pillai.\nThe ticket is open again and our support team will continue working on it.',
      fields: ['number', 'subject', 'priority', 'status', 'assignedAgent', 'assignedTeam'],
      outro: 'Our team will keep you informed about further progress.', thanks: 'Thank you for your patience.',
    },
  },
  {
    name: 'reopen not approved', event: 'TICKET_REOPEN_DECIDED', variant: 'rejected', tag: 'Reopen Not Approved', vars: { by: 'Meera Pillai', note: 'Raise a new one.' },
    content: {
      intro: 'Your request to reopen the following ticket has been reviewed by Meera Pillai and was not approved.\nThe ticket therefore remains closed.',
      fields: ['number', 'subject', 'priority', 'status', 'assignedAgent', 'closedDate'], sections: [{ title: 'Remarks', body: 'Raise a new one.' }],
      outro: 'If the issue still needs attention, please raise a new support ticket through the portal and refer to this ticket number where relevant.',
    },
  },
];

interface LetterCase { name: string; event: string; variant?: string; vars: Record<string, string | null>; subject: string; letter: LetterEmail; linkUrl?: string | null }
const letterCases: LetterCase[] = [
  {
    name: 'asset request', event: 'APPROVAL_REQUESTED', variant: 'asset',
    vars: { ticketNumber: 'TCK-42', ticketSubject: 'New joiner', requestedBy: 'Ravi Kumar', asset: 'LAP-0417 — Dell', assetCode: 'LAP-0417', assetName: 'Dell', assetType: 'Laptop', remarks: null },
    subject: '[Asset Request] - TCK-42 · Asset request: LAP-0417 — Dell', linkUrl: 'https://p/tickets/1?tab=approvals',
    letter: {
      greetName: 'Meera', intro: 'Ravi Kumar has requested your approval for an asset on the following support ticket.\nPlease review the request and approve or reject it.',
      table: { heading: 'Asset Request Details', rows: [['Ticket Number', 'TCK-42'], ['Subject', 'New joiner'], ['Requested By', 'Ravi Kumar'], ['Asset', 'LAP-0417 — Dell'], ['Asset Type', 'Laptop'], ['Remarks', null]] },
      outro: 'You can approve or reject the request from the Approvals tab of the ticket.', link: { label: 'Review Request', url: 'https://p/tickets/1?tab=approvals' }, orgName: 'Acme Corp',
    },
  },
  {
    name: 'approval request, no requester name', event: 'APPROVAL_REQUESTED', variant: 'approval',
    vars: { ticketNumber: 'TCK-42', ticketSubject: 'Budget', requestedBy: null, asset: null, assetType: null, remarks: 'Please approve' },
    subject: '[Approval Required] - TCK-42 · Approval requested: Budget', linkUrl: 'https://p/tickets/1?tab=approvals',
    letter: {
      greetName: 'Meera', intro: 'A colleague has requested your approval on the following support ticket.\nPlease review the request and approve or reject it.',
      table: { heading: 'Approval Request Details', rows: [['Ticket Number', 'TCK-42'], ['Subject', 'Budget'], ['Requested By', null], ['Asset', null], ['Asset Type', null], ['Remarks', 'Please approve']] },
      outro: 'You can approve or reject the request from the Approvals tab of the ticket.', link: { label: 'Review Request', url: 'https://p/tickets/1?tab=approvals' }, orgName: 'Acme Corp',
    },
  },
  {
    name: 'product request', event: 'PRODUCT_REQUESTED', vars: { title: 'New product request', summary: 'Initech requested SAP B1. Note: urgent' },
    subject: '[Product Request] - New product request', linkUrl: 'https://p/admin/product-requests',
    letter: {
      greetName: 'Ravi', intro: 'Initech requested SAP B1. Note: urgent\nThe request needs a decision from you or another administrator.',
      outro: 'Please open Product Requests in the portal to grant or decline it.', link: { label: 'View Product Requests', url: 'https://p/admin/product-requests' }, orgName: 'Acme Corp',
    },
  },
  {
    name: 'coverage reminder to client — expiring', event: 'COVERAGE_REMINDER_CLIENT', variant: 'expiring', vars: { title: 'AMC for B1 ends in 30 day(s)', summary: 'The AMC for B1 ends on X. Renew to keep service running.' },
    subject: '[Renewal Reminder] - AMC for B1 ends in 30 day(s)', linkUrl: 'https://p/my-products',
    letter: {
      greetName: 'Initech Inc', intro: 'The AMC for B1 ends on X. Renew to keep service running.\nTo continue receiving support without interruption, please renew your service before it ends.',
      outro: 'Please contact us to renew or extend your service. Your coverage details are available under My Products in the support portal.',
      link: { label: 'View My Products', url: 'https://p/my-products' }, thanks: 'Thank you for choosing our support services.', orgName: 'Acme Corp',
    },
  },
  {
    name: 'coverage reminder to client — expired', event: 'COVERAGE_REMINDER_CLIENT', variant: 'expired', vars: { title: 'AMC ended for B1', summary: 'The AMC for B1 has ended.' },
    subject: '[Coverage Ended] - AMC ended for B1', linkUrl: 'https://p/my-products',
    letter: {
      greetName: 'Initech Inc', intro: 'The AMC for B1 has ended.\nTo continue receiving support without interruption, please renew your service with us.',
      outro: 'Please contact us to renew or extend your service. Your coverage details are available under My Products in the support portal.',
      link: { label: 'View My Products', url: 'https://p/my-products' }, thanks: 'Thank you for choosing our support services.', orgName: 'Acme Corp',
    },
  },
  {
    name: 'coverage reminder to admins — expiring', event: 'COVERAGE_REMINDER_PROVIDER', variant: 'expiring', vars: { title: 'Initech: AMC ends in 30 day(s)', summary: "Initech's AMC ends on X. Follow up on the renewal." },
    subject: '[Renewal Due] - Initech: AMC ends in 30 day(s)', linkUrl: 'https://p/admin/clients/1',
    letter: {
      intro: "Initech's AMC ends on X. Follow up on the renewal.\nPlease follow up with the client on the renewal before the coverage ends.",
      outro: "You can renew or extend the coverage from the client's screen in the portal.", link: { label: 'View Client', url: 'https://p/admin/clients/1' }, orgName: 'Acme Corp',
    },
  },
  {
    name: 'coverage reminder to admins — expired', event: 'COVERAGE_REMINDER_PROVIDER', variant: 'expired', vars: { title: 'Initech: AMC has ended', summary: "Initech's AMC has ended." },
    subject: '[Coverage Ended] - Initech: AMC has ended', linkUrl: 'https://p/admin/clients/1',
    letter: {
      intro: "Initech's AMC has ended.\nPlease follow up with the client on renewing their coverage.",
      outro: "You can renew or extend the coverage from the client's screen in the portal.", link: { label: 'View Client', url: 'https://p/admin/clients/1' }, orgName: 'Acme Corp',
    },
  },
  {
    name: 'support hours alert', event: 'SUPPORT_HOURS_ALERT', vars: { pct: '85', agreedHours: '100', usedHours: '85', remainingHours: '15', thresholdPct: '80' },
    subject: '[Support Hours Alert] - 85% used', linkUrl: 'https://p/my-products',
    letter: {
      greetName: 'Initech Inc',
      intro: 'This is to inform you that 85% of your agreed support hours for the current support period have been used.\nPlease plan your upcoming support requests accordingly.',
      table: { heading: 'Support Hours Details', rows: [['Agreed Hours', '100'], ['Hours Used', '85'], ['Hours Remaining', '15'], ['Usage', '85%']] },
      outro: 'This notification is sent when usage crosses 80% of the agreed hours. If you expect to need more support hours, please contact us to extend your service.',
      link: { label: 'View My Products', url: 'https://p/my-products' }, thanks: 'Thank you for choosing our support services.', orgName: 'Acme Corp',
    },
  },
  {
    name: 'password reset', event: 'PASSWORD_RESET', vars: { username: 'ivan', email: 'ivan@x.com' },
    subject: '[Password Reset] - Support Portal', linkUrl: 'https://p/reset?t=1',
    letter: {
      greetName: 'ivan',
      intro: 'We have received a request to reset the password for your support portal account.\nPlease use the link below to choose a new password. For your security, the link expires in 1 hour.',
      table: { heading: 'Account Details', rows: [['Username', 'ivan'], ['Email', 'ivan@x.com']] },
      outro: 'If you did not request a password reset, please ignore this email — your password will remain unchanged.',
      link: { label: 'Reset Password', url: 'https://p/reset?t=1' }, orgName: 'Acme Corp',
    },
  },
  {
    name: 'SMTP test — global, no host', event: 'SMTP_TEST', variant: 'global', vars: { host: null, address: 's@x.com', sentAt: 'Mon' },
    subject: '[Test Email] - Mail settings are working', linkUrl: null,
    letter: {
      fallbackGreeting: 'Administrator',
      intro: 'This is a test email from the ticketing system to confirm that your mail settings are working.\nAs you have received it, ticket notifications and other system emails will be delivered successfully.',
      table: { heading: 'Connection Details', rows: [['Mail Server', 'Your mail server'], ['Sent To', 's@x.com'], ['Sent At', 'Mon'], ['Settings', 'Platform (global) email settings']] },
      outro: 'No action is required. If you did not run this test, please review the email configuration in the portal.',
      orgName: null,
    },
  },
];

// The welcome email, as `customer-companies/welcome-email.ts` built it.
const welcomeOld = (existing: boolean) => renderLetter({
  greetName: null, fallbackGreeting: 'Customer',
  intro: existing
    ? "You have been made the administrator of Initech Inc's account on our support portal.\nYour existing login now opens it, with the temporary password given below."
    : 'We are pleased to inform you that a support portal account has been created for Initech Inc, and you have been set up as its administrator.\nYou can now raise and track your support requests with us online.',
  table: { heading: 'Sign-in Details', rows: [['Company', 'Initech Inc'], ['Portal URL', 'https://p/login'], ['Username', 'ivan'], ['Email', 'ivan@x.com'], ['Temporary Password', 'T@1']] },
  sections: [{
    title: "As your company's administrator, you can",
    body: [
      'Raise support tickets for your products and follow each one through to resolution',
      'Add your colleagues under My Team, so they can raise tickets too',
      'Review and approve the tickets your team raises before they reach us',
      'See your products, support hours and coverage in one place',
    ],
  }, {
    // Added since (client request): the help guides attached to the email.
    title: 'Help guides (attached to this email)',
    body: [
      'Tickets – Client Guide: raising a ticket and following it through to resolution',
      'Change Requests – Client Guide: raising a change request and giving your approvals on it',
    ],
  }],
  outro:
    'Please change your password after you first sign in: click your name at the top right and choose Change Password.\n' +
    'Your username must be typed exactly as shown above, capitals included, or you may sign in with your email address instead. ' +
    'If you forget your password, use Forgot password on the sign-in page.\n\n' +
    'Please keep your password confidential — Acme Corp will never ask you for it. If you were not expecting this email, please let us know.',
  link: { label: 'Sign in to the Portal', url: 'https://p/login' },
  thanks: 'Welcome aboard. We look forward to supporting Initech Inc.',
  orgName: 'Acme Corp',
});

describe('"Other" email template defaults reproduce the old emails', () => {
  it.each(ticketCases.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    const old = renderTicketEmail(facts, c.content, 'Reader');
    const now = renderTicketTemplate(svc, svc.defaultFor(c.event, recipientOf(c.event), c.variant ?? ''), facts, { vars: c.vars, greetName: 'Reader' });
    expect(now.subject).toBe(ticketSubject(facts, c.tag));
    expect(now.html).toBe(old.html);
    expect(now.text).toBe(old.text);
  });

  it.each(letterCases.map((c) => [c.name, c] as const))('%s', async (_n, c) => {
    const old = renderLetter(c.letter);
    const now = await svc.render(null, c.event, recipientOf(c.event), {
      variant: c.variant, vars: c.vars, greetName: c.letter.greetName, fallbackGreeting: c.letter.fallbackGreeting,
      linkUrl: c.linkUrl, orgName: c.letter.orgName,
    });
    expect(now.subject).toBe(c.subject);
    expect(now.html).toBe(old.html);
    expect(now.text).toBe(old.text);
  });

  it.each([['new login', false], ['existing login', true]] as const)('welcome — %s', async (_n, existing) => {
    const old = welcomeOld(existing);
    const now = await svc.render(null, 'CLIENT_ADMIN_WELCOME', 'CLIENT_ADMIN', {
      variant: existing ? 'existingLogin' : 'newLogin',
      vars: { company: 'Initech Inc', provider: 'Acme Corp', loginUrl: 'https://p/login', username: 'ivan', email: 'ivan@x.com', password: 'T@1' },
      greetName: null, fallbackGreeting: 'Customer', linkUrl: 'https://p/login', orgName: 'Acme Corp',
    });
    expect(now.subject).toBe('[Account Created] - Initech Inc Support Portal');
    expect(now.html).toBe(old.html);
    expect(now.text).toBe(old.text);
  });
});

function recipientOf(event: string) { return OTHER_EVENTS[event].recipient.key; }
