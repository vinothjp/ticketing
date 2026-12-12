/**
 * Transport Request vocabulary (client request — the TR Review screen). Its own
 * file, like `tasks/task-status.ts`, so the tasks and change-request services
 * can read the gates without importing the transports module. Mirrored in
 * frontend `pages/transports/transportMeta.ts`.
 *
 * A TR's path is SAP's: Created (DEV) → Released → Imported to QA → QA passed →
 * Imported to PRD. QA failed sends it back to DEV for the fix; Cancelled drops it.
 * Where the client product needs customer approval (`trPrdApproval`), QA passed
 * moves straight on to Awaiting customer approval, and only Customer approved
 * may be imported to PRD (Customer rejected goes back to DEV).
 * "TR pending" is not a stored status — it is a task marked TR required with no
 * TR yet.
 */
export const TR_STATUSES = [
  'DEV', 'RELEASED', 'QA', 'QA_PASSED', 'QA_FAILED',
  'AWAITING_APPROVAL', 'CUSTOMER_APPROVED', 'CUSTOMER_REJECTED',
  'PRD', 'CANCELLED',
] as const;
export type TrStatus = (typeof TR_STATUSES)[number];

export const TR_STATUS_LABELS: Record<TrStatus, string> = {
  DEV: 'Created (DEV)',
  RELEASED: 'Released',
  QA: 'Imported to QA',
  QA_PASSED: 'QA passed',
  QA_FAILED: 'QA failed',
  AWAITING_APPROVAL: 'Awaiting customer approval',
  CUSTOMER_APPROVED: 'Customer approved',
  CUSTOMER_REJECTED: 'Customer rejected',
  PRD: 'Imported to PRD',
  CANCELLED: 'Cancelled',
};

export const TR_TYPES = ['WORKBENCH', 'CUSTOMIZING'] as const;

/**
 * The moves a provider may make from each status, given whether the client
 * product needs customer approval. The customer's own decision (Awaiting →
 * Customer approved / rejected) is not here — it has its own door.
 *
 * The setting is read live, so switching it mid-way is handled: on, a TR already
 * at QA passed is sent for approval (it can't go to PRD); off, a TR still awaiting
 * may be imported straight away.
 */
export function trNext(status: string, approval: boolean): TrStatus[] {
  switch (status) {
    case 'DEV': return ['RELEASED', 'CANCELLED'];
    case 'RELEASED': return ['QA', 'CANCELLED'];
    case 'QA': return ['QA_PASSED', 'QA_FAILED'];
    case 'QA_FAILED': return ['DEV', 'CANCELLED'];
    case 'QA_PASSED': return approval ? ['AWAITING_APPROVAL', 'CANCELLED'] : ['PRD', 'CANCELLED'];
    case 'AWAITING_APPROVAL': return approval ? ['CANCELLED'] : ['PRD', 'CANCELLED'];
    case 'CUSTOMER_APPROVED': return ['PRD', 'CANCELLED'];
    case 'CUSTOMER_REJECTED': return ['DEV', 'CANCELLED'];
    default: return [];
  }
}

/**
 * Who makes each move (an Admin always may):
 * - CONSULTANT — the task's assignee or whoever recorded the TR: release it, take a
 *   failed or rejected one back to DEV, cancel one;
 * - BASIS — the client product's Basis team (the "basis" technical assistance
 *   category's consultants): the imports to QA and PRD;
 * - FUNCTIONAL — the ticket's functional side (agent / functional head) or the CR's
 *   functional agent: the QA result, and sending a TR for the customer's approval.
 */
export type TrMover = 'CONSULTANT' | 'BASIS' | 'FUNCTIONAL';
export const TR_MOVER: Record<Exclude<TrStatus, 'CUSTOMER_APPROVED' | 'CUSTOMER_REJECTED'>, TrMover> = {
  DEV: 'CONSULTANT',
  RELEASED: 'CONSULTANT',
  CANCELLED: 'CONSULTANT',
  QA: 'BASIS',
  PRD: 'BASIS',
  QA_PASSED: 'FUNCTIONAL',
  QA_FAILED: 'FUNCTIONAL',
  AWAITING_APPROVAL: 'FUNCTIONAL',
};

/** Moves that must say why. */
export const TR_REMARKS_REQUIRED: TrStatus[] = ['QA_FAILED', 'CANCELLED', 'CUSTOMER_REJECTED'];

/** Released or further along (not failed or rejected) — what a CR task needs before it completes. */
export const TR_RELEASED_OR_LATER: TrStatus[] = ['RELEASED', 'QA', 'QA_PASSED', 'AWAITING_APPROVAL', 'CUSTOMER_APPROVED', 'PRD'];

export const trLabel = (s: string) => TR_STATUS_LABELS[s as TrStatus] ?? s;
