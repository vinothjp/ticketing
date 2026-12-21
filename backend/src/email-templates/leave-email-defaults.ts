import type { AudienceDefaults, EmailFieldDef, EmailTemplateContent, PlaceholderDef } from './email-template-types';

/**
 * The built-in Leave & Permission email templates — the starting copy every
 * organization's templates begin from, and what Reset puts back. Edit a
 * template on the Email Configuration screen, not here. One event serves leave
 * and permission alike (client request); `{{kind}}` says which it is.
 *
 * Audiences: the approver reads the `agent` wording, the employee the `client`
 * wording ("your request"), the Admins (if a tenant adds them) the `staff` wording.
 */

/** The rows a leave email can show, in their default order. Empty ones are left out. */
export const LEAVE_EMAIL_FIELDS: EmailFieldDef[] = [
  { key: 'requestNumber', label: 'Request No' },
  { key: 'employee', label: 'Employee' },
  { key: 'employeeId', label: 'Employee ID' },
  { key: 'kind', label: 'Type' },
  { key: 'leaveType', label: 'Leave type' },
  { key: 'dates', label: 'Date(s)' },
  { key: 'dayPart', label: 'Day part' },
  { key: 'time', label: 'Time' },
  { key: 'duration', label: 'Duration' },
  { key: 'reason', label: 'Reason' },
  { key: 'status', label: 'Status' },
  { key: 'decidedBy', label: 'Decided by' },
  { key: 'decisionNote', label: 'Note' },
];

export const LEAVE_PLACEHOLDERS: PlaceholderDef[] = [
  { key: 'requestNumber', hint: 'Request number, e.g. LV-000012' },
  { key: 'kind', hint: 'Leave or Permission' },
  { key: 'employee', hint: 'The employee the request is for' },
  { key: 'dates', hint: 'The date, or the date range of a leave' },
  { key: 'by', hint: 'Who approved, rejected or cancelled it' },
  { key: 'note', hint: 'The note given with the decision or cancellation' },
];

const FIELDS = LEAVE_EMAIL_FIELDS.map(({ key, label }) => ({ key, label }));

const w = (subject: string, intro: string): EmailTemplateContent => ({
  subject,
  intro,
  tableHeading: 'Request Details',
  fields: FIELDS,
  sections: [],
  linkLabel: 'View Request',
});

export const LEAVE_EMAIL_DEFAULTS: Record<string, AudienceDefaults> = {
  LEAVE_REQUESTED: {
    agent: w(
      '[{{kind}} Request] - {{requestNumber}} {{employee}}',
      '{{employee}} has requested {{kind}} for {{dates}}. Kindly review the request and approve or reject it.',
    ),
    staff: w('[{{kind}} Request] - {{requestNumber}} {{employee}}', '{{employee}} has requested {{kind}} for {{dates}}.'),
  },
  LEAVE_APPROVED: {
    client: w('[{{kind}} Approved] - {{requestNumber}}', 'Your {{kind}} request for {{dates}} has been approved by {{by}}.'),
    agent: w('[{{kind}} Approved] - {{requestNumber}} {{employee}}', "{{by}} has approved {{employee}}'s {{kind}} request for {{dates}}."),
    staff: w('[{{kind}} Approved] - {{requestNumber}} {{employee}}', "{{by}} has approved {{employee}}'s {{kind}} request for {{dates}}."),
  },
  LEAVE_REJECTED: {
    client: w('[{{kind}} Rejected] - {{requestNumber}}', 'Your {{kind}} request for {{dates}} has been rejected by {{by}}.'),
    agent: w('[{{kind}} Rejected] - {{requestNumber}} {{employee}}', "{{by}} has rejected {{employee}}'s {{kind}} request for {{dates}}."),
    staff: w('[{{kind}} Rejected] - {{requestNumber}} {{employee}}', "{{by}} has rejected {{employee}}'s {{kind}} request for {{dates}}."),
  },
  LEAVE_RECORDED: {
    client: w('[{{kind}} Recorded] - {{requestNumber}}', '{{by}} has recorded {{kind}} for you on {{dates}}, already approved.'),
    staff: w('[{{kind}} Recorded] - {{requestNumber}} {{employee}}', '{{by}} has recorded {{kind}} for {{employee}} on {{dates}}, already approved.'),
  },
  LEAVE_CANCEL_REQUESTED: {
    agent: w(
      '[{{kind}} Cancellation Request] - {{requestNumber}} {{employee}}',
      '{{employee}} has asked to cancel their approved {{kind}} for {{dates}}. Kindly approve or reject the cancellation.',
    ),
    staff: w('[{{kind}} Cancellation Request] - {{requestNumber}} {{employee}}', '{{employee}} has asked to cancel their approved {{kind}} for {{dates}}.'),
  },
  LEAVE_CANCEL_APPROVED: {
    client: w('[{{kind}} Cancellation Approved] - {{requestNumber}}', 'Your request to cancel your {{kind}} for {{dates}} has been approved by {{by}}. The {{kind}} is cancelled.'),
    agent: w('[{{kind}} Cancellation Approved] - {{requestNumber}} {{employee}}', "{{by}} has approved {{employee}}'s request to cancel their {{kind}} for {{dates}}."),
    staff: w('[{{kind}} Cancellation Approved] - {{requestNumber}} {{employee}}', "{{by}} has approved {{employee}}'s request to cancel their {{kind}} for {{dates}}."),
  },
  LEAVE_CANCEL_REJECTED: {
    client: w('[{{kind}} Cancellation Rejected] - {{requestNumber}}', 'Your request to cancel your {{kind}} for {{dates}} has been rejected by {{by}}. The {{kind}} stays approved.'),
    agent: w('[{{kind}} Cancellation Rejected] - {{requestNumber}} {{employee}}', "{{by}} has rejected {{employee}}'s request to cancel their {{kind}} for {{dates}}."),
    staff: w('[{{kind}} Cancellation Rejected] - {{requestNumber}} {{employee}}', "{{by}} has rejected {{employee}}'s request to cancel their {{kind}} for {{dates}}."),
  },
  LEAVE_CANCELLED: {
    client: w('[{{kind}} Cancelled] - {{requestNumber}}', 'Your {{kind}} request for {{dates}} has been cancelled by {{by}}.'),
    agent: w('[{{kind}} Cancelled] - {{requestNumber}} {{employee}}', "{{by}} has cancelled {{employee}}'s {{kind}} request for {{dates}}."),
    staff: w('[{{kind}} Cancelled] - {{requestNumber}} {{employee}}', "{{by}} has cancelled {{employee}}'s {{kind}} request for {{dates}}."),
  },
};
