import type { AudienceDefaults, EmailFieldDef, EmailTemplateContent, PlaceholderDef } from './email-template-types';

/**
 * The built-in Change Request email templates — the starting copy every
 * organization's templates begin from, and what Reset puts back. The wording is
 * exactly what the CR flow sent before templates existed (client request: the
 * app is live, so nothing a customer receives may change until an Admin edits
 * it). Edit a template on the Email Configuration screen, not here.
 */

/** The rows a Change Request email can show, in their default order. */
export const CR_EMAIL_FIELDS: EmailFieldDef[] = [
  { key: 'crNumber', label: 'Change Request' },
  { key: 'title', label: 'Title' },
  { key: 'customer', label: 'Customer' },
  { key: 'stage', label: 'Stage' },
  { key: 'type', label: 'Type' },
  { key: 'functionalAgent', label: 'Functional agent' },
  // Shown to the customer and Admins only, whatever the template says.
  { key: 'amount', label: 'Commercial amount' },
  // Sent with the amount (client request); money, so the same audience.
  { key: 'deliveryDate', label: 'Agreed delivery date' },
  { key: 'product', label: 'Product' },
  { key: 'module', label: 'Module' },
  { key: 'fsdAgent', label: 'FSD approval agent' },
];

export const CR_PLACEHOLDERS: PlaceholderDef[] = [
  { key: 'crNumber', hint: 'CR number, e.g. CR-000012' },
  { key: 'crTitle', hint: 'The CR title' },
  { key: 'customer', hint: 'The customer (client) name' },
  { key: 'description', hint: 'The CR description' },
  { key: 'comment', hint: "The provider's comment sent with an approval" },
  { key: 'reason', hint: "The customer's comment on their decision" },
  { key: 'agentName', hint: 'The agent just assigned (FSD approval agent or functional agent)' },
  { key: 'message', hint: 'A chat message' },
  { key: 'taskTitle', hint: 'An implementation task' },
  { key: 'defectCode', hint: 'A UAT defect, e.g. D-001' },
  { key: 'defectDescription', hint: "The defect's description" },
  { key: 'scenario', hint: "The defect's UAT scenario" },
  { key: 'review', hint: "The customer's review" },
];

const FIELDS = CR_EMAIL_FIELDS.slice(0, 7).map(({ key, label }) => ({ key, label }));

/** One audience's email — the shared table, link and sign-off around it. */
const w = (subject: string, intro: string, sections: { title: string; body: string }[] = []): EmailTemplateContent => ({
  subject,
  intro,
  tableHeading: 'Change Request Details',
  fields: FIELDS,
  sections,
  linkLabel: 'View Change Request',
});

const comment = [{ title: 'Comments', body: '{{comment}}' }];
const reply = [{ title: "Customer's comment", body: '{{reason}}' }];
const chargeToClient = w(
  '[Change Request - Commercial] - {{crNumber}}',
  'We have reviewed your change request. It is chargeable: please open it and accept the charge so that we can prepare the functional specification. The amount will follow for your approval.',
  comment,
);
const rejected = (what: string) => ({
  staff: w('[Change Request - Rejected by Customer] - {{crNumber}}', `The customer has rejected the ${what}.`, reply),
});

export const CR_EMAIL_DEFAULTS: Record<string, AudienceDefaults> = {
  CR_RAISED: {
    staff: w(
      '[Change Request Raised] - {{crNumber}}',
      '{{customer}} has raised a new change request. Please review it and decide whether it is commercial or free, and assign the functional agent.',
      [{ title: 'Description', body: '{{description}}' }],
    ),
  },
  // New with templates (client request).
  CR_CREATED: {
    client: w(
      '[Change Request Created] - {{crNumber}}',
      'A new change request has been created for you. You can follow its progress on the portal.',
      [{ title: 'Description', body: '{{description}}' }],
    ),
    staff: w('[Change Request Created] - {{crNumber}}', 'A new change request has been created for {{customer}}.'),
  },
  CR_CHARGE_SENT: {
    client: chargeToClient,
    staff: w('[Change Request Reviewed] - {{crNumber}}', 'The change request has been reviewed as commercial.'),
  },
  CR_CHARGE_RESENT: {
    client: chargeToClient,
    staff: w('[Change Request Reviewed] - {{crNumber}}', 'The charge has been sent to the customer again to accept.'),
  },
  CR_REVIEWED_FREE: {
    client: w('[Change Request - Free] - {{crNumber}}', 'We have reviewed your change request. It will be done free of charge, and work will begin shortly.'),
    staff: w('[Change Request Reviewed] - {{crNumber}}', 'The change request has been reviewed as free.'),
  },
  // New with the FSD approval agent (client request).
  CR_FSD_AGENT_ASSIGNED: {
    agent: w(
      '[Change Request Assigned - FSD] - {{crNumber}}',
      'You have been assigned as the FSD approval agent on this change request. Please prepare the functional specification and send it to the customer for approval.',
    ),
    staff: w('[Change Request Assigned - FSD] - {{crNumber}}', '{{agentName}} is now the FSD approval agent on this change request.'),
  },
  CR_AGENT_ASSIGNED: {
    agent: w('[Change Request Assigned] - {{crNumber}}', 'You have been assigned as the functional agent on this change request.'),
    staff: w('[Change Request Assigned] - {{crNumber}}', '{{agentName}} is now the functional agent on this change request.'),
  },
  CR_CHARGE_ACCEPTED: {
    staff: w(
      '[Change Request - Charge Accepted] - {{crNumber}}',
      'The customer has accepted that this change is chargeable. It can move to Planning for the functional specification.',
      reply,
    ),
  },
  CR_CHARGE_REJECTED: rejected('acceptance of the charge'),
  CR_FSD_SENT: {
    client: w(
      '[Functional Specification for Approval] - {{crNumber}}',
      'The functional specification for your change request is ready. Please open the change request to review and approve it.',
      comment,
    ),
    staff: w('[Functional Specification Sent] - {{crNumber}}', 'The functional specification has been sent to the customer for approval.'),
  },
  CR_FSD_APPROVED: {
    staff: w(
      '[Functional Specification Approved] - {{crNumber}}',
      'The customer has approved the functional specification. The change can move on.',
      reply,
    ),
  },
  CR_FSD_REJECTED: rejected('functional specification'),
  CR_QUOTE_SENT: {
    client: w(
      '[Commercial Approval] - {{crNumber}}',
      'The commercial amount for your change request is ready. Please open the change request to review and approve it.',
      comment,
    ),
    staff: w('[Commercial Amount Sent] - {{crNumber}}', 'The commercial amount has been sent to the customer for approval.'),
  },
  CR_QUOTE_APPROVED: {
    staff: w(
      '[Commercial Approved] - {{crNumber}}',
      'The customer has approved the commercial amount. An Admin now picks the functional agent, which moves the change to Implementation.',
      reply,
    ),
  },
  CR_QUOTE_REJECTED: rejected('commercial amount'),
  CR_MESSAGE_POSTED: {
    client: w('[Change Request Message] - {{crNumber}}', 'There is a new message on your change request.', [{ title: 'Message', body: '{{message}}' }]),
    staff: w('[Change Request Message] - {{crNumber}}', 'There is a new message on this change request.', [{ title: 'Message', body: '{{message}}' }]),
  },
  CR_TASK_ASSIGNED: {
    agent: w('[Change Request Task Assigned] - {{crNumber}}', 'You have been assigned a task on this change request: {{taskTitle}}.'),
  },
  // ---- new with templates (client request) ----
  CR_UAT_STARTED: {
    staff: w('[UAT Started] - {{crNumber}}', 'The customer has kicked off UAT on this change request.'),
  },
  CR_UAT_CLOSED: {
    staff: w('[UAT Closed] - {{crNumber}}', 'The customer has closed UAT on this change request. It can move to Release.'),
  },
  CR_DEFECT_RAISED: {
    staff: w(
      '[UAT Defect Raised] - {{crNumber}}',
      'The customer has raised a defect during UAT.',
      [{ title: 'Defect {{defectCode}}', body: '{{defectDescription}}' }, { title: 'Scenario', body: '{{scenario}}' }],
    ),
  },
  CR_DEFECT_ASSIGNED: {
    agent: w(
      '[UAT Defect Assigned] - {{crNumber}}',
      'A UAT defect on this change request has been assigned to you: {{defectCode}}.',
      [{ title: 'Defect', body: '{{defectDescription}}' }, { title: 'Scenario', body: '{{scenario}}' }],
    ),
  },
  CR_REVIEW_SUBMITTED: {
    staff: w(
      '[Change Request - Review Submitted] - {{crNumber}}',
      'The customer has written their review of this change. Please read it and acknowledge it to close the change request.',
      [{ title: "Customer's review", body: '{{review}}' }],
    ),
  },
  CR_CLOSED: {
    client: w('[Change Request Closed] - {{crNumber}}', 'Your review has been acknowledged. {{crNumber}} {{crTitle}} has been closed successfully.'),
    staff: w('[Change Request Closed] - {{crNumber}}', '{{crNumber}} {{crTitle}} has been closed successfully.'),
  },
};
