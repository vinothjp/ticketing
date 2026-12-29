import { EVENT_PHRASE } from './ticket-email-defaults';
import type { EmailFieldRef, EmailSection, EmailTemplateContent } from './email-template-types';

/**
 * The one email (client request): an event with a starred recipient on the
 * Email Configuration screen goes out once — the starred recipient in To,
 * everyone else on CC — so everyone reads the same, standard letter:
 * "This is to inform you that <what happened>." over every detail any of the
 * event's recipients used to get. Stored under this recipient key; edited on
 * the template page like any other.
 */
export const ONE_EMAIL_RECIPIENT = 'ONE_EMAIL';

const PHRASE: Record<string, string> = {
  // Change Requests
  CR_RAISED: 'a new change request has been raised',
  CR_CREATED: 'a new change request has been created',
  CR_CHARGE_SENT: "the following change request has been reviewed as chargeable, and the charge has been sent for the customer's acceptance",
  CR_CHARGE_RESENT: "the charge for the following change request has been sent again for the customer's acceptance",
  CR_REVIEWED_FREE: 'the following change request has been reviewed and will be carried out free of charge',
  CR_FSD_AGENT_ASSIGNED: 'an FSD approval agent has been assigned to the following change request',
  CR_AGENT_ASSIGNED: 'a functional agent has been assigned to the following change request',
  CR_CHARGE_ACCEPTED: 'the customer has accepted the charge for the following change request',
  CR_CHARGE_REJECTED: 'the customer has rejected the charge for the following change request',
  CR_FSD_SENT: "the functional specification (FSD) for the following change request has been sent for the customer's approval",
  CR_FSD_APPROVED: 'the customer has approved the functional specification (FSD) for the following change request',
  CR_FSD_REJECTED: 'the customer has rejected the functional specification (FSD) for the following change request',
  CR_QUOTE_SENT: "the commercial amount for the following change request has been sent for the customer's approval",
  CR_QUOTE_APPROVED: 'the customer has approved the commercial amount for the following change request',
  CR_QUOTE_REJECTED: 'the customer has rejected the commercial amount for the following change request',
  CR_MESSAGE_POSTED: 'a new message has been posted on the following change request',
  CR_TASK_ASSIGNED: 'an implementation task on the following change request has been assigned',
  CR_UAT_STARTED: 'the customer has started UAT on the following change request',
  CR_UAT_CLOSED: 'the customer has closed UAT on the following change request',
  CR_DEFECT_RAISED: 'a UAT defect has been raised on the following change request',
  CR_DEFECT_ASSIGNED: 'a UAT defect on the following change request has been assigned',
  CR_REVIEW_SUBMITTED: 'the customer has submitted their review of the following change request',
  CR_CLOSED: 'the following change request has been closed',
  // Bug reports
  BUG_REPORTED: 'a new bug has been reported',
  BUG_IN_PROGRESS: 'work has started on the following bug',
  BUG_FIXED: 'the following bug has been fixed',
  BUG_CLOSED: 'the following bug has been closed',
  BUG_REOPENED: 'the following bug has been reopened',
  BUG_COMMENTED: 'a new comment has been added to the following bug',
  // Leave & Permission
  LEAVE_REQUESTED: 'the following request is waiting for approval',
  LEAVE_APPROVED: 'the following request has been approved',
  LEAVE_REJECTED: 'the following request has been rejected',
  LEAVE_CANCELLED: 'the following request has been cancelled',
  LEAVE_RECORDED: 'the following request has been recorded as approved',
  LEAVE_CANCEL_REQUESTED: 'cancellation of the following approved request has been requested',
  LEAVE_CANCEL_APPROVED: 'the cancellation of the following request has been approved',
  LEAVE_CANCEL_REJECTED: 'the cancellation of the following request has been rejected, and it stays approved',
};

/** What happened, as the standard letter's opening says it. */
export const oneEmailPhrase = (event: string) =>
  PHRASE[event] ?? `the following ticket ${EVENT_PHRASE[event] ?? 'has been updated'}`;

/**
 * The standard letter for an event, built from the wording each of its
 * recipients had: the subject, table heading and link of the first (staff,
 * then agent, then client), and every row and section any of them carried,
 * each once.
 */
export function standardLetter(event: string, byRecipient: Record<string, EmailTemplateContent>): EmailTemplateContent {
  const pref = ['staff', 'agent', 'client'];
  const all = [
    ...pref.filter((k) => byRecipient[k]).map((k) => byRecipient[k]),
    ...Object.entries(byRecipient).filter(([k]) => !pref.includes(k)).map(([, t]) => t),
  ];
  const base = all[0];
  const fields: EmailFieldRef[] = [];
  const sections: EmailSection[] = [];
  for (const t of all) {
    for (const f of t.fields) {
      // Each fact once, and no two rows under one label.
      const same = (x: EmailFieldRef) => x.label === f.label || (f.key !== 'text' && x.key === f.key);
      if (!fields.some(same)) fields.push({ ...f });
    }
    for (const sec of t.sections) if (!sections.some((x) => x.title === sec.title)) sections.push({ ...sec });
  }
  // The facts first, then the description, then the event's own rows (reason, resolution…), as every letter reads.
  const tail = (f: EmailFieldRef) => (f.key === 'description' ? 1 : f.key === 'text' || f.key === 'resolution' ? 2 : 0);
  fields.sort((x, y) => tail(x) - tail(y));
  return {
    subject: base?.subject ?? event,
    intro: `This is to inform you that ${oneEmailPhrase(event)}.`,
    tableHeading: all.find((t) => t.tableHeading)?.tableHeading ?? null,
    fields,
    sections,
    outro: null,
    thanks: null,
    signOff: null,
    linkLabel: base?.linkLabel ?? null,
  };
}
