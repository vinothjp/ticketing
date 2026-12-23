import type { EmailFieldDef, EmailTemplateContent, PlaceholderDef } from './email-template-types';
import { TICKET_EMAIL_FIELDS, acceptedFields, created, mail, resolution, rows, subject, text } from './ticket-email-defaults';

/**
 * The "Other" emails (client request) — every system email that is not an
 * Email Configuration event: approvals, reopen requests, the welcome email,
 * password reset, coverage reminders and the rest. Their recipients are fixed
 * by the flow that sends them (shown, not changeable); only the wording is a
 * template. The defaults are exactly what these emails said before templates
 * existed (`other-email-defaults.spec.ts` holds the old wording).
 */

export interface OtherEventDef {
  label: string;
  /** Who it goes to — one fixed recipient key, with how the screen names it. */
  recipient: { key: string; label: string };
  /** Ticket-shaped: the ticket's facts and Ticket Details rows; else text rows only. */
  ticket?: boolean;
  variants?: { key: string; label: string }[];
  placeholders: PlaceholderDef[];
  /** variant ('' = the only one) → wording. */
  defaults: Record<string, EmailTemplateContent>;
}

const P = (key: string, hint: string): PlaceholderDef => ({ key, hint });
const TICKET_P = [P('client', 'The client the ticket is for'), P('ticketNumber', 'e.g. TCK-000123'), P('subject', "The ticket's subject"), P('status', "The ticket's status now")];

/** A letter with its own rows (no ticket table). */
const letter = (o: {
  subject: string; intro: string; tableHeading?: string; rows?: [string, string][]; sections?: { title: string; body: string }[];
  outro?: string; linkLabel?: string; thanks?: string;
}): EmailTemplateContent => ({
  subject: o.subject,
  intro: o.intro,
  tableHeading: o.tableHeading ?? null,
  fields: (o.rows ?? []).map(([label, value]) => text(label, value)),
  sections: o.sections ?? [],
  outro: o.outro ?? null,
  thanks: o.thanks ?? null,
  signOff: null,
  linkLabel: o.linkLabel ?? null,
});

const YOUR_WHAT = 'Your {{templateName}}{{#company}} for {{company}}{{/company}}';

export const OTHER_EVENTS: Record<string, OtherEventDef> = {
  // ---- ticket notices outside Email Configuration ----
  TICKET_HELD_RECEIPT: {
    label: 'Ticket received — waiting for approval', ticket: true,
    recipient: { key: 'RAISER', label: 'Who raised it' },
    placeholders: TICKET_P,
    defaults: {
      '': {
        ...created('Your support request has been successfully registered in our service desk.'),
        intro: 'Your support request has been successfully registered in our service desk.\nIt needs approval before our support team can take action, and you will be informed at each step.',
      },
    },
  },
  TICKET_APPROVAL_REQUESTED: {
    label: 'Ticket waiting for Admin approval', ticket: true,
    recipient: { key: 'TENANT_ADMINS', label: 'Admins' },
    placeholders: [...TICKET_P, P('who', 'Who raised it'), P('templateName', "The ticket's template"), P('forClient', 'The client (when staff raised it)'), P('forwardedBy', 'The company admin who approved it first')],
    defaults: {
      '': mail({
        subject: subject('Approval Required'),
        intro: '{{who}} has raised the following {{templateName}}{{#forClient}} ({{forClient}}){{/forClient}}, which requires your approval.{{#forwardedBy}} Approved by their company admin, {{forwardedBy}}.{{/forwardedBy}}\nNo agent can be assigned and no work can begin on it until it is approved.',
        fields: rows('number', 'subject', 'requestedBy', 'client', 'category', 'priority', 'status', 'createdDate'),
        outro: 'Please review the request under Awaiting approval on the ticket list and approve or reject it. The requester will be informed of your decision.',
        linkLabel: 'Review Request',
      }),
    },
  },
  TICKET_COMPANY_APPROVAL_REQUESTED: {
    label: 'Ticket waiting for company admin approval', ticket: true,
    recipient: { key: 'CLIENT_ADMIN', label: 'Client admin' },
    placeholders: [...TICKET_P, P('who', 'Who raised it'), P('templateName', "The ticket's template")],
    defaults: {
      '': mail({
        subject: subject('Approval Required'),
        intro: '{{who}} has raised the following {{templateName}}, which requires your approval.\nIt will be sent to your service provider only once you approve it.',
        fields: rows('number', 'subject', 'requestedBy', 'department', 'category', 'priority', 'status', 'createdDate'),
        outro: 'Please review the request under Awaiting approval on your ticket list and approve or reject it. {{who}} will be informed of your decision.',
        linkLabel: 'Review Request',
      }),
    },
  },
  TICKET_APPROVAL_DECIDED: {
    label: 'Ticket approval decided', ticket: true,
    recipient: { key: 'RAISER_AND_REQUESTOR', label: 'Who raised it, and the requestor' },
    variants: [
      { key: 'changeApproved', label: 'Change request approved' },
      { key: 'approved', label: 'Approved' },
      { key: 'rejected', label: 'Not approved' },
    ],
    placeholders: [...TICKET_P, P('templateName', "The ticket's template"), P('company', 'The client'), P('crNumber', 'The change request it became'), P('reason', 'Why it was not approved')],
    defaults: {
      changeApproved: mail({
        subject: subject('Change Request Approved'),
        intro: `${YOUR_WHAT} has been reviewed and approved.\n{{#crNumber}}It is registered in Change Request as {{crNumber}}, where its progress continues.{{/crNumber}}{{^crNumber}}Its progress continues in Change Request.{{/crNumber}}`,
        fields: rows('number', 'subject', 'priority', 'status'),
        outro: 'You can follow the change through the ticketing portal.',
      }),
      approved: mail({
        subject: subject('Approved'),
        intro: `${YOUR_WHAT} has been reviewed and accepted by our support team.\nThe ticket is now open and will be handled by the responsible support personnel; its SLA started on approval.`,
        fields: acceptedFields,
        outro: 'Our team will keep you informed about further progress.',
        thanks: 'Thank you for your patience.',
      }),
      rejected: mail({
        subject: subject('Not Approved'),
        intro: `${YOUR_WHAT} has been reviewed and was not approved.\nNo work will be carried out on this ticket.`,
        fields: rows('number', 'subject', 'category', 'priority', 'status'),
        extra: [text('Reason', '{{reason}}')],
        outro: 'You may raise a new request with the required changes through the ticketing portal at any time.',
      }),
    },
  },
  TICKET_SENT_TO_PROVIDER: {
    label: 'Ticket sent on to the provider for approval', ticket: true,
    recipient: { key: 'RAISER', label: 'Who raised it' },
    placeholders: [...TICKET_P, P('approverName', 'The company admin who approved it'), P('templateName', "The ticket's template")],
    defaults: {
      '': mail({
        subject: subject('Sent for Approval'),
        intro: '{{approverName|Your company admin}} has approved your {{templateName}}, and it has been sent to your service provider for approval.\nYou will be informed as soon as it is decided.',
        fields: rows('number', 'subject', 'category', 'priority', 'status', 'createdDate'),
        outro: 'You can track the status of your request through the ticketing portal.',
        thanks: 'Thank you for your patience.',
      }),
    },
  },
  TICKET_REJECTED_BY_COMPANY: {
    label: 'Ticket not approved by the company admin', ticket: true,
    recipient: { key: 'REQUESTOR', label: 'Requestor' },
    placeholders: [...TICKET_P, P('reason', 'Why it was not approved')],
    defaults: {
      '': mail({
        subject: subject('Not Approved'),
        intro: 'Your support request has been reviewed by your company admin and was not approved.\nNo work will be carried out on this ticket.',
        fields: rows('number', 'subject', 'category', 'priority', 'status', 'createdDate'),
        extra: [text('Reason', '{{reason}}')],
        outro: 'You may raise a new request with the required changes through the ticketing portal at any time.',
      }),
    },
  },
  TICKET_NEEDS_AGENT: {
    label: 'Ticket needs an agent', ticket: true,
    recipient: { key: 'PROJECT_MANAGER', label: 'Project manager' },
    placeholders: [...TICKET_P, P('company', 'The client'), P('reason', 'Why nobody could be assigned')],
    defaults: {
      '': mail({
        subject: subject('Assignment Required'),
        intro: "The following support ticket{{#company}} from {{company}}{{/company}} has no agent assigned, as {{reason}}.\nAs the project manager for this client's product, please assign an agent so that work can begin within the defined SLA.",
        fields: rows('number', 'subject', 'requestedBy', 'client', 'product', 'category', 'priority', 'status', 'createdDate', 'dueDate'),
        outro: 'Please open the ticket, select an agent in the Assigned agent field and save. The requester will be informed once an agent is assigned.',
        linkLabel: 'Assign Ticket',
      }),
    },
  },
  TICKET_REOPEN_REQUESTED: {
    label: 'Ticket reopen requested', ticket: true,
    recipient: { key: 'REOPEN_DECIDER', label: 'Project manager (else Admins)' },
    placeholders: [...TICKET_P, P('who', 'Who asked'), P('reason', 'The reason given')],
    defaults: {
      '': mail({
        subject: subject('Reopen Requested'),
        intro: '{{who}} has requested to reopen the following ticket.\nThe ticket remains closed until the request is approved.',
        fields: rows('number', 'subject', 'requestedBy', 'client', 'priority', ['status', 'Current Status'], 'assignedAgent', 'resolvedDate'),
        extra: [resolution('Previous Resolution'), text('Reason for Reopening', '{{reason}}')],
        outro: 'Please review the previous resolution and the reason given, then approve or reject the request under Awaiting approval on the ticket list.',
        linkLabel: 'Review Request',
      }),
    },
  },
  TICKET_REOPEN_DECIDED: {
    label: 'Ticket reopen request decided', ticket: true,
    recipient: { key: 'REOPEN_REQUESTER', label: 'Who asked' },
    variants: [{ key: 'approved', label: 'Approved' }, { key: 'rejected', label: 'Not approved' }],
    placeholders: [...TICKET_P, P('by', 'Who decided'), P('note', 'Their remarks')],
    defaults: {
      approved: mail({
        subject: subject('Reopen Approved'),
        intro: 'Your request to reopen the following ticket has been approved by {{by}}.\nThe ticket is open again and our support team will continue working on it.',
        fields: rows('number', 'subject', 'priority', 'status', 'assignedAgent', 'assignedTeam'),
        outro: 'Our team will keep you informed about further progress.',
        thanks: 'Thank you for your patience.',
      }),
      rejected: mail({
        subject: subject('Reopen Not Approved'),
        intro: 'Your request to reopen the following ticket has been reviewed by {{by}} and was not approved.\nThe ticket therefore remains closed.',
        fields: rows('number', 'subject', 'priority', 'status', 'assignedAgent', 'closedDate'),
        extra: [text('Remarks', '{{note}}')],
        outro: 'If the issue still needs attention, please raise a new support ticket through the portal and refer to this ticket number where relevant.',
      }),
    },
  },

  // ---- everything else ----
  APPROVAL_REQUESTED: {
    label: 'Approval or asset request on a ticket',
    recipient: { key: 'APPROVER', label: 'The approver asked' },
    variants: [{ key: 'approval', label: 'Approval' }, { key: 'asset', label: 'Asset request' }],
    placeholders: [
      P('ticketNumber', 'e.g. TCK-000123'), P('ticketSubject', "The ticket's subject"), P('requestedBy', 'Who asked'),
      P('asset', 'The asset, e.g. LAP-0417 — Dell laptop'), P('assetCode', 'The asset id'), P('assetName', "The asset's name"),
      P('assetType', "The asset's type"), P('remarks', 'Their remarks'),
    ],
    defaults: {
      approval: letter({
        subject: '[Approval Required] - {{ticketNumber}} · Approval requested: {{ticketSubject}}',
        intro: '{{requestedBy|A colleague}} has requested your approval on the following support ticket.\nPlease review the request and approve or reject it.',
        tableHeading: 'Approval Request Details',
        rows: [['Ticket Number', '{{ticketNumber}}'], ['Subject', '{{ticketSubject}}'], ['Requested By', '{{requestedBy}}'], ['Asset', '{{asset}}'], ['Asset Type', '{{assetType}}'], ['Remarks', '{{remarks}}']],
        outro: 'You can approve or reject the request from the Approvals tab of the ticket.',
        linkLabel: 'Review Request',
      }),
      asset: letter({
        subject: '[Asset Request] - {{ticketNumber}} · Asset request: {{assetCode}} — {{assetName}}',
        intro: '{{requestedBy|A colleague}} has requested your approval for an asset on the following support ticket.\nPlease review the request and approve or reject it.',
        tableHeading: 'Asset Request Details',
        rows: [['Ticket Number', '{{ticketNumber}}'], ['Subject', '{{ticketSubject}}'], ['Requested By', '{{requestedBy}}'], ['Asset', '{{asset}}'], ['Asset Type', '{{assetType}}'], ['Remarks', '{{remarks}}']],
        outro: 'You can approve or reject the request from the Approvals tab of the ticket.',
        linkLabel: 'Review Request',
      }),
    },
  },
  PRODUCT_REQUESTED: {
    label: 'Product requested by a client',
    recipient: { key: 'PRODUCT_REQUEST_DECIDERS', label: "Admins, and the client's account manager" },
    placeholders: [P('title', 'The notice title'), P('summary', 'What was requested (the bell text)')],
    defaults: {
      '': letter({
        subject: '[Product Request] - {{title}}',
        intro: '{{summary}}\nThe request needs a decision from you or another administrator.',
        outro: 'Please open Product Requests in the portal to grant or decline it.',
        linkLabel: 'View Product Requests',
      }),
    },
  },
  // TR Review (client request): a Transport Request was released and waits for the
  // client's approval before it is imported to the QA system.
  TR_QA_APPROVAL_REQUESTED: {
    label: 'Transport Request waiting for customer approval (before QA)',
    recipient: { key: 'CUSTOMER_ADMIN', label: "The client's Customer admin" },
    placeholders: [
      P('trNumber', 'e.g. S4DK900123'), P('source', 'The ticket or change request, e.g. TCK-000241'),
      P('taskTitle', 'The task the TR belongs to'), P('description', "The TR's description"),
    ],
    defaults: {
      '': letter({
        subject: '[TR Approval - QA] - {{trNumber}} · {{source}}',
        intro: 'A Transport Request has been released and is ready to move to your QA system for testing.\nIt needs your approval before it is imported to QA.',
        tableHeading: 'Transport Request Details',
        rows: [['TR Number', '{{trNumber}}'], ['Ticket / Change Request', '{{source}}'], ['Task', '{{taskTitle}}'], ['Description', '{{description}}']],
        outro: 'Please approve or reject it from TR Review in the support portal.',
        linkLabel: 'Review Transport Requests',
      }),
    },
  },
  // TR Review (client request): a Transport Request passed QA and waits for the
  // client's approval before it is imported to production.
  TR_APPROVAL_REQUESTED: {
    label: 'Transport Request waiting for customer approval (before production)',
    recipient: { key: 'CUSTOMER_ADMIN', label: "The client's Customer admin" },
    placeholders: [
      P('trNumber', 'e.g. S4DK900123'), P('source', 'The ticket or change request, e.g. TCK-000241'),
      P('taskTitle', 'The task the TR belongs to'), P('description', "The TR's description"),
    ],
    defaults: {
      '': letter({
        subject: '[TR Approval] - {{trNumber}} · {{source}}',
        intro: 'A Transport Request has passed testing in the QA system and is ready to move to your production system.\nIt needs your approval before it is imported to production.',
        tableHeading: 'Transport Request Details',
        rows: [['TR Number', '{{trNumber}}'], ['Ticket / Change Request', '{{source}}'], ['Task', '{{taskTitle}}'], ['Description', '{{description}}']],
        outro: 'Please approve or reject it from TR Review in the support portal.',
        linkLabel: 'Review Transport Requests',
      }),
    },
  },
  COVERAGE_REMINDER_CLIENT: {
    label: 'Coverage reminder to the client',
    recipient: { key: 'CLIENT_CONTACT', label: "The client's contact email" },
    variants: [{ key: 'expiring', label: 'Ending soon' }, { key: 'expired', label: 'Ended' }],
    placeholders: [P('title', 'e.g. "AMC for SAP Business One ends in 30 day(s)"'), P('summary', 'What is ending and when (the bell text)')],
    defaults: {
      expiring: letter({
        subject: '[Renewal Reminder] - {{title}}',
        intro: '{{summary}}\nTo continue receiving support without interruption, please renew your service before it ends.',
        outro: 'Please contact us to renew or extend your service. Your coverage details are available under My Products in the support portal.',
        linkLabel: 'View My Products',
        thanks: 'Thank you for choosing our support services.',
      }),
      expired: letter({
        subject: '[Coverage Ended] - {{title}}',
        intro: '{{summary}}\nTo continue receiving support without interruption, please renew your service with us.',
        outro: 'Please contact us to renew or extend your service. Your coverage details are available under My Products in the support portal.',
        linkLabel: 'View My Products',
        thanks: 'Thank you for choosing our support services.',
      }),
    },
  },
  COVERAGE_REMINDER_PROVIDER: {
    label: 'Coverage reminder to Admins',
    recipient: { key: 'TENANT_ADMINS', label: 'Admins' },
    variants: [{ key: 'expiring', label: 'Ending soon' }, { key: 'expired', label: 'Ended' }],
    placeholders: [P('title', 'e.g. "Initech: AMC for SAP ends in 30 day(s)"'), P('summary', 'What is ending and when (the bell text)')],
    defaults: {
      expiring: letter({
        subject: '[Renewal Due] - {{title}}',
        intro: '{{summary}}\nPlease follow up with the client on the renewal before the coverage ends.',
        outro: "You can renew or extend the coverage from the client's screen in the portal.",
        linkLabel: 'View Client',
      }),
      expired: letter({
        subject: '[Coverage Ended] - {{title}}',
        intro: '{{summary}}\nPlease follow up with the client on renewing their coverage.',
        outro: "You can renew or extend the coverage from the client's screen in the portal.",
        linkLabel: 'View Client',
      }),
    },
  },
  SUPPORT_HOURS_ALERT: {
    label: 'Support hours running low',
    recipient: { key: 'CLIENT_CONTACT', label: "The client's contact email" },
    placeholders: [P('pct', 'Share used, e.g. 85'), P('agreedHours', 'Agreed hours'), P('usedHours', 'Hours used'), P('remainingHours', 'Hours left'), P('thresholdPct', 'The alert threshold, %')],
    defaults: {
      '': letter({
        subject: '[Support Hours Alert] - {{pct}}% used',
        intro: 'This is to inform you that {{pct}}% of your agreed support hours for the current support period have been used.\nPlease plan your upcoming support requests accordingly.',
        tableHeading: 'Support Hours Details',
        rows: [['Agreed Hours', '{{agreedHours}}'], ['Hours Used', '{{usedHours}}'], ['Hours Remaining', '{{remainingHours}}'], ['Usage', '{{pct}}%']],
        outro: 'This notification is sent when usage crosses {{thresholdPct}}% of the agreed hours. If you expect to need more support hours, please contact us to extend your service.',
        linkLabel: 'View My Products',
        thanks: 'Thank you for choosing our support services.',
      }),
    },
  },
  CLIENT_ADMIN_WELCOME: {
    label: 'Welcome email to a client admin',
    recipient: { key: 'CLIENT_ADMIN', label: "The client's new admin" },
    variants: [{ key: 'newLogin', label: 'New login' }, { key: 'existingLogin', label: 'Existing login linked' }],
    placeholders: [P('company', 'The client'), P('provider', 'Your organization'), P('loginUrl', 'The sign-in page'), P('username', 'Their username'), P('email', 'Their email'), P('password', 'The temporary password')],
    defaults: Object.fromEntries((['newLogin', 'existingLogin'] as const).map((v) => [v, letter({
      subject: '[Account Created] - {{company}} Support Portal',
      intro: v === 'existingLogin'
        ? "You have been made the administrator of {{company}}'s account on our support portal.\nYour existing login now opens it, with the temporary password given below."
        : 'We are pleased to inform you that a support portal account has been created for {{company}}, and you have been set up as its administrator.\nYou can now raise and track your support requests with us online.',
      tableHeading: 'Sign-in Details',
      rows: [['Company', '{{company}}'], ['Portal URL', '{{loginUrl}}'], ['Username', '{{username}}'], ['Email', '{{email}}'], ['Temporary Password', '{{password}}']],
      sections: [{
        title: "As your company's administrator, you can",
        body: [
          '- Raise support tickets for your products and follow each one through to resolution',
          '- Add your colleagues under My Team, so they can raise tickets too',
          '- Review and approve the tickets your team raises before they reach us',
          '- See your products, support hours and coverage in one place',
        ].join('\n'),
      }, {
        // The client help guides go with every welcome email as attachments
        // (client request; `customer-companies/client-help-guides.ts`).
        title: 'Help guides (attached to this email)',
        body: [
          '- Tickets – Client Guide: raising a ticket and following it through to resolution',
          '- Change Requests – Client Guide: raising a change request and giving your approvals on it',
        ].join('\n'),
      }],
      outro: 'Please change your password after you first sign in: click your name at the top right and choose Change Password.\n' +
        'Your username must be typed exactly as shown above, capitals included, or you may sign in with your email address instead. ' +
        'If you forget your password, use Forgot password on the sign-in page.\n\n' +
        'Please keep your password confidential — {{provider}} will never ask you for it. If you were not expecting this email, please let us know.',
      linkLabel: 'Sign in to the Portal',
      thanks: 'Welcome aboard. We look forward to supporting {{company}}.',
    })])),
  },
  PASSWORD_RESET: {
    label: 'Password reset',
    recipient: { key: 'USER', label: 'The user who asked' },
    placeholders: [P('username', 'Their username'), P('email', 'Their email')],
    defaults: {
      '': letter({
        subject: '[Password Reset] - Support Portal',
        intro: 'We have received a request to reset the password for your support portal account.\nPlease use the link below to choose a new password. For your security, the link expires in 1 hour.',
        tableHeading: 'Account Details',
        rows: [['Username', '{{username}}'], ['Email', '{{email}}']],
        outro: 'If you did not request a password reset, please ignore this email — your password will remain unchanged.',
        linkLabel: 'Reset Password',
      }),
    },
  },
  SMTP_TEST: {
    label: 'Test email (Test Connection)',
    recipient: { key: 'SENDER', label: 'The mail settings’ own From address' },
    variants: [{ key: 'tenant', label: 'Organization settings' }, { key: 'global', label: 'Platform settings' }],
    placeholders: [P('host', 'The mail server'), P('address', 'Where it was sent'), P('sentAt', 'When')],
    defaults: Object.fromEntries((['tenant', 'global'] as const).map((v) => [v, letter({
      subject: '[Test Email] - Mail settings are working',
      intro: 'This is a test email from the ticketing system to confirm that your mail settings are working.\nAs you have received it, ticket notifications and other system emails will be delivered successfully.',
      tableHeading: 'Connection Details',
      rows: [
        ['Mail Server', '{{host|Your mail server}}'], ['Sent To', '{{address}}'], ['Sent At', '{{sentAt}}'],
        ['Settings', v === 'tenant' ? 'Organization email settings' : 'Platform (global) email settings'],
      ],
      outro: 'No action is required. If you did not run this test, please review the email configuration in the portal.',
    })])),
  },
};

export const OTHER_EVENT_KEYS = Object.keys(OTHER_EVENTS);
/** The ticket-shaped "Other" emails read the ticket rows; the rest have only their own text rows. */
export const otherFields = (event: string): EmailFieldDef[] => (OTHER_EVENTS[event]?.ticket ? TICKET_EMAIL_FIELDS : []);
