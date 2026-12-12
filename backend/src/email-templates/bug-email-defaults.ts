import type { AudienceDefaults, EmailFieldDef, EmailTemplateContent, PlaceholderDef } from './email-template-types';

/**
 * The built-in Ticketing Bug Reporting email templates — the starting copy every
 * organization's templates begin from, and what Reset puts back. Edit a
 * template on the Email Configuration screen, not here.
 *
 * Audiences: the developer reads the `agent` wording, the reporter the
 * `client` wording ("you reported"), the Admins the `staff` wording.
 */

/** The rows a bug email can show, in their default order. */
export const BUG_EMAIL_FIELDS: EmailFieldDef[] = [
  { key: 'bugNumber', label: 'Bug ID' },
  { key: 'subject', label: 'Subject' },
  { key: 'screen', label: 'Screen / page' },
  { key: 'severity', label: 'Severity' },
  { key: 'status', label: 'Status' },
  { key: 'reportedBy', label: 'Reported by' },
  { key: 'reportedOn', label: 'Reported on' },
  { key: 'developer', label: 'Developer' },
  { key: 'description', label: 'Description' },
  // The developer's fix notes — blank (and left out) until the bug is fixed.
  { key: 'resolution', label: 'Resolution' },
];

export const BUG_PLACEHOLDERS: PlaceholderDef[] = [
  { key: 'bugNumber', hint: 'Bug ID, e.g. BUG-000012' },
  { key: 'subject', hint: "The bug's subject" },
  { key: 'reportedBy', hint: 'Who reported the bug' },
  { key: 'by', hint: 'Who did what the email is about (closed, reopened, commented)' },
  { key: 'reason', hint: 'The reason given for a reopen' },
  { key: 'comment', hint: 'A conversation message on the bug' },
  { key: 'days', hint: 'The auto-close window in days (closed automatically)' },
];

const FIELDS = BUG_EMAIL_FIELDS.map(({ key, label }) => ({ key, label }));

const w = (subject: string, intro: string, sections: { title: string; body: string }[] = []): EmailTemplateContent => ({
  subject,
  intro,
  tableHeading: 'Bug Details',
  fields: FIELDS,
  sections,
  linkLabel: 'View Bug',
});

const reason = [{ title: 'Reason', body: '{{reason}}' }];
const comment = [{ title: 'Message', body: '{{comment}}' }];

/**
 * A bug closes two ways: the reporter (or an Admin) confirms the fix, or the
 * Organization screen's auto-close window passes after the fix.
 */
export const BUG_VARIANTS: Record<string, { key: string; label: string }[]> = {
  BUG_CLOSED: [
    { key: 'reporter', label: 'Closed by the reporter' },
    { key: 'auto', label: 'Closed automatically' },
  ],
};

export const BUG_CLOSED_AUTO: AudienceDefaults = {
  agent: w('[Bug Closed] - {{bugNumber}} {{subject}}', 'The bug was closed automatically — the reporter did not close or reopen it within {{days}} day(s) of the fix.'),
  staff: w('[Bug Closed] - {{bugNumber}} {{subject}}', 'The following bug was closed automatically, {{days}} day(s) after it was fixed.'),
};

export const BUG_EMAIL_DEFAULTS: Record<string, AudienceDefaults> = {
  BUG_REPORTED: {
    agent: w(
      '[Bug Reported] - {{bugNumber}} {{subject}}',
      '{{reportedBy}} has reported a bug in the ticketing system. Please look into it and update its status as you work on it.',
    ),
    staff: w('[Bug Reported] - {{bugNumber}} {{subject}}', 'A new bug has been reported in the ticketing system.'),
  },
  BUG_IN_PROGRESS: {
    client: w('[Bug In Progress] - {{bugNumber}} {{subject}}', 'The developer has started working on the bug you reported.'),
    staff: w('[Bug In Progress] - {{bugNumber}} {{subject}}', 'The developer has started working on the following bug.'),
  },
  BUG_FIXED: {
    client: w(
      '[Bug Fixed] - {{bugNumber}} {{subject}}',
      'The bug you reported has been fixed. Kindly check it and close the bug — or reopen it with a reason if the problem is still there.',
    ),
    staff: w('[Bug Fixed] - {{bugNumber}} {{subject}}', 'The following bug has been marked as fixed. It closes once the reporter confirms it.'),
  },
  BUG_CLOSED: {
    agent: w('[Bug Closed] - {{bugNumber}} {{subject}}', '{{by}} has confirmed the fix and closed the bug.'),
    staff: w('[Bug Closed] - {{bugNumber}} {{subject}}', '{{by}} has closed the following bug.'),
  },
  BUG_REOPENED: {
    agent: w('[Bug Reopened] - {{bugNumber}} {{subject}}', '{{by}} has reopened the bug — the problem is still there.', reason),
    staff: w('[Bug Reopened] - {{bugNumber}} {{subject}}', '{{by}} has reopened the following bug.', reason),
  },
  BUG_COMMENTED: {
    client: w('[Bug Message] - {{bugNumber}} {{subject}}', '{{by}} has sent a message on the bug you reported.', comment),
    agent: w('[Bug Message] - {{bugNumber}} {{subject}}', '{{by}} has sent a message on the bug.', comment),
    staff: w('[Bug Message] - {{bugNumber}} {{subject}}', '{{by}} has sent a message on the bug.', comment),
  },
};
