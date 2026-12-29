/**
 * Transport Request vocabulary (client request — the TR Review screen). Its own
 * file, like `tasks/task-status.ts`, so the tasks and change-request services
 * can read the gates without importing the transports module. Mirrored in
 * frontend `pages/transports/transportMeta.ts`.
 *
 * A TR's path is SAP's: Created (DEV) → Released → Imported to QA → QA passed →
 * Imported to PRD. QA failed — and a customer rejection, before QA or before PRD —
 * ends the TR as Rejected (client request): final like Cancelled, and the fix is a
 * new TR. QA_FAILED and CUSTOMER_REJECTED are retired (their TRs were moved to
 * Rejected by `manual/tr_ticket_level_rejected.sql`); they stay listed only so old
 * history entries keep their labels. Cancelled drops a TR.
 * The client product sets two customer approvals, each on its own (client request):
 * before QA (`trQaApproval`) Released moves straight on to Awaiting customer
 * approval (QA) — approved, the Basis team imports it to QA; rejected, it goes
 * straight back to DEV — and before production (`trPrdApproval`) QA passed moves on
 * to Awaiting customer approval (PRD), where only Customer approved (PRD) may be
 * imported (Customer rejected goes back to DEV).
 * "TR pending" is not a stored status — it is a task marked TR required with no
 * TR yet.
 */
export const TR_STATUSES = [
  'DEV', 'RELEASED', 'QA_APPROVAL', 'QA_APPROVED', 'QA', 'QA_PASSED', 'QA_FAILED',
  'AWAITING_APPROVAL', 'CUSTOMER_APPROVED', 'CUSTOMER_REJECTED',
  'PRD', 'REJECTED', 'CANCELLED',
] as const;
export type TrStatus = (typeof TR_STATUSES)[number];

export const TR_STATUS_LABELS: Record<TrStatus, string> = {
  DEV: 'Created (DEV)',
  RELEASED: 'Released',
  QA_APPROVAL: 'Awaiting customer approval (QA)',
  QA_APPROVED: 'Customer approved (QA)',
  QA: 'Imported to QA',
  QA_PASSED: 'QA passed',
  QA_FAILED: 'QA failed',
  AWAITING_APPROVAL: 'Awaiting customer approval (PRD)',
  CUSTOMER_APPROVED: 'Customer approved (PRD)',
  CUSTOMER_REJECTED: 'Customer rejected (PRD)',
  PRD: 'Imported to PRD',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
};

/** Settled for good — nothing further happens to these. */
export const TR_FINAL: TrStatus[] = ['PRD', 'REJECTED', 'CANCELLED'];
/** No longer counts towards a task's or ticket's TRs (a new one is raised instead). */
export const TR_DEAD: TrStatus[] = ['REJECTED', 'CANCELLED'];

export const TR_TYPES = ['WORKBENCH', 'CUSTOMIZING'] as const;

/**
 * The moves a provider may make from each status, given whether the client
 * product needs customer approval. The customer's own decisions (Awaiting (QA) →
 * Customer approved (QA) / back to DEV, Awaiting (PRD) → Customer approved /
 * rejected) are not here — they have their own door.
 *
 * The setting is read live, so switching it mid-way is handled: on, a TR already
 * Released or at QA passed is sent for approval (it can't be imported); off, a TR
 * still awaiting may be imported straight away.
 */
/** Which customer approvals the client product asks for: before QA, before production. */
export interface TrApproval { qa: boolean; prd: boolean }

export function trNext(status: string, approval: TrApproval): TrStatus[] {
  switch (status) {
    case 'DEV': return ['RELEASED', 'CANCELLED'];
    case 'RELEASED': return approval.qa ? ['QA_APPROVAL', 'CANCELLED'] : ['QA', 'CANCELLED'];
    case 'QA_APPROVAL': return approval.qa ? ['CANCELLED'] : ['QA', 'CANCELLED'];
    case 'QA_APPROVED': return ['QA', 'CANCELLED'];
    case 'QA': return ['QA_PASSED', 'REJECTED'];
    case 'QA_PASSED': return approval.prd ? ['AWAITING_APPROVAL', 'CANCELLED'] : ['PRD', 'CANCELLED'];
    case 'AWAITING_APPROVAL': return approval.prd ? ['CANCELLED'] : ['PRD', 'CANCELLED'];
    case 'CUSTOMER_APPROVED': return ['PRD', 'CANCELLED'];
    default: return [];
  }
}

/**
 * Who makes each move (an Admin always may):
 * - CONSULTANT — the task's assignee or whoever recorded the TR: release it (and so
 *   send it for the customer's QA approval) and cancel one (a rejected TR is final —
 *   the fix is a new TR); on a ticket-level TR, the ticket's agent or whoever recorded it;
 * - BASIS — the client product's Basis team (the "basis" technical assistance
 *   category's consultants): the imports to QA and PRD;
 * - FUNCTIONAL — the ticket's functional side (agent / functional head) or the CR's
 *   functional agent: the QA result (QA failed = Rejected), and sending a TR for the customer's approval.
 */
export type TrMover = 'CONSULTANT' | 'BASIS' | 'FUNCTIONAL';
export const TR_MOVER: Record<Exclude<TrStatus, 'CUSTOMER_APPROVED' | 'CUSTOMER_REJECTED' | 'QA_APPROVED'>, TrMover> = {
  DEV: 'CONSULTANT',
  RELEASED: 'CONSULTANT',
  QA_APPROVAL: 'CONSULTANT',
  CANCELLED: 'CONSULTANT',
  QA: 'BASIS',
  PRD: 'BASIS',
  QA_PASSED: 'FUNCTIONAL',
  QA_FAILED: 'FUNCTIONAL',
  REJECTED: 'FUNCTIONAL',
  AWAITING_APPROVAL: 'FUNCTIONAL',
};

/** Moves that must say why. */
export const TR_REMARKS_REQUIRED: TrStatus[] = ['REJECTED', 'CANCELLED'];

/** Released or further along (not failed or rejected) — what a CR task needs before it completes. */
export const TR_RELEASED_OR_LATER: TrStatus[] = ['RELEASED', 'QA_APPROVAL', 'QA_APPROVED', 'QA', 'QA_PASSED', 'AWAITING_APPROVAL', 'CUSTOMER_APPROVED', 'PRD'];

/** The customer's decisions: which approval a TR awaits, and where each answer takes it. */
export const TR_AWAITING_CUSTOMER: TrStatus[] = ['QA_APPROVAL', 'AWAITING_APPROVAL'];
export const TR_CUSTOMER_DECISION: Record<string, { approved: TrStatus; rejected: TrStatus; stage: 'QA' | 'PRD' }> = {
  QA_APPROVAL: { approved: 'QA_APPROVED', rejected: 'REJECTED', stage: 'QA' },
  AWAITING_APPROVAL: { approved: 'CUSTOMER_APPROVED', rejected: 'REJECTED', stage: 'PRD' },
};

export const trLabel = (s: string) => TR_STATUS_LABELS[s as TrStatus] ?? s;
