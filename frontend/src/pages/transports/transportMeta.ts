/**
 * Transport Request vocabulary — mirrors backend `transports/transport-status.ts`
 * (client request — the TR Review screen). "TR pending" is not stored: it is a
 * task marked TR required with no TR yet.
 */
export type TrStatus = 'DEV' | 'RELEASED' | 'QA_APPROVAL' | 'QA_APPROVED' | 'QA' | 'QA_PASSED' | 'QA_FAILED'
  | 'AWAITING_APPROVAL' | 'CUSTOMER_APPROVED' | 'CUSTOMER_REJECTED' | 'PRD' | 'REJECTED' | 'CANCELLED';
export type TrStatusOrPending = TrStatus | 'PENDING';
/** What a TR hangs on: a ticket task, a CR task, or the ticket itself (client request). */
export type TrTaskKind = 'TICKET_TASK' | 'CR_TASK' | 'TICKET';

export const TR_STATUS_LABELS: Record<TrStatusOrPending, string> = {
  PENDING: 'TR pending',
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
/**
 * In path order — the tiles and the status filter. QA failed and Customer
 * rejected (PRD) are retired (client request): both, and a rejection before QA,
 * end the TR as Rejected — final, like Cancelled; the fix is a new TR.
 */
export const TR_STATUS_ORDER: TrStatusOrPending[] = [
  'PENDING', 'DEV', 'RELEASED', 'QA_APPROVAL', 'QA_APPROVED', 'QA', 'QA_PASSED', 'AWAITING_APPROVAL', 'CUSTOMER_APPROVED', 'PRD', 'REJECTED', 'CANCELLED',
];
/** Settled for good, and no longer counted (a rejected or cancelled TR is replaced by a new one). */
export const TR_DEAD: string[] = ['REJECTED', 'CANCELLED'];
export const TR_FINAL: string[] = ['PRD', 'REJECTED', 'CANCELLED'];

/** Bold colour-coded pills, the list screens' palette. */
export const TR_PILL: Record<TrStatusOrPending, string> = {
  PENDING: 'bg-muted text-muted-foreground',
  DEV: 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300',
  RELEASED: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300',
  QA_APPROVAL: 'bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300',
  QA_APPROVED: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950/40 dark:text-cyan-300',
  QA: 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300',
  QA_PASSED: 'bg-teal-100 text-teal-800 dark:bg-teal-950/40 dark:text-teal-300',
  QA_FAILED: 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300',
  AWAITING_APPROVAL: 'bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300',
  CUSTOMER_APPROVED: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950/40 dark:text-cyan-300',
  CUSTOMER_REJECTED: 'bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300',
  PRD: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
  REJECTED: 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300',
  CANCELLED: 'bg-muted text-muted-foreground line-through',
};
/** The tiles' count colour, matching the pills. */
export const TR_TILE: Record<TrStatusOrPending, string> = {
  PENDING: 'text-muted-foreground',
  DEV: 'text-blue-600 dark:text-blue-400',
  RELEASED: 'text-indigo-600 dark:text-indigo-400',
  QA_APPROVAL: 'text-violet-600 dark:text-violet-400',
  QA_APPROVED: 'text-cyan-600 dark:text-cyan-400',
  QA: 'text-amber-600 dark:text-amber-400',
  QA_PASSED: 'text-teal-600 dark:text-teal-400',
  QA_FAILED: 'text-red-600 dark:text-red-400',
  AWAITING_APPROVAL: 'text-violet-600 dark:text-violet-400',
  CUSTOMER_APPROVED: 'text-cyan-600 dark:text-cyan-400',
  CUSTOMER_REJECTED: 'text-rose-600 dark:text-rose-400',
  PRD: 'text-emerald-600 dark:text-emerald-400',
  REJECTED: 'text-red-600 dark:text-red-400',
  CANCELLED: 'text-muted-foreground',
};

export const trLabel = (s?: string | null) => (s && TR_STATUS_LABELS[s as TrStatusOrPending]) || s || '';
export const trPill = (s?: string | null) => (s && TR_PILL[s as TrStatusOrPending]) || TR_PILL.PENDING;

export const TR_TYPES = [
  { value: 'WORKBENCH', label: 'Workbench' },
  { value: 'CUSTOMIZING', label: 'Customizing' },
] as const;
export const trTypeLabel = (v?: string | null) => TR_TYPES.find((t) => t.value === v)?.label ?? v ?? '';

/** Moves that must say why. */
export const TR_REMARKS_REQUIRED: TrStatus[] = ['REJECTED', 'CANCELLED'];

/**
 * What a task grid's TR column says: nothing when TR isn't required, "TR pending"
 * with no TR yet, else how many of the live TRs are in PRD.
 */
export function trSummary(trRequired: boolean | undefined, statuses: string[] | undefined, taskStatus?: string) {
  if (!trRequired && !statuses?.length) return null;
  const live = (statuses ?? []).filter((s) => !TR_DEAD.includes(s));
  // A finished task takes no TRs, so it is never "TR pending".
  if (!live.length && ['DONE', 'CANCELLED', 'NOT_COMPLETED'].includes(taskStatus ?? '')) return null;
  if (!live.length) return { pending: true, text: 'TR pending', title: 'Marked TR required — no Transport Request yet' };
  const inPrd = live.filter((s) => s === 'PRD').length;
  return {
    pending: false,
    text: `${live.length} TR · ${inPrd}/${live.length} PRD`,
    title: `${live.length} Transport Request${live.length === 1 ? '' : 's'}, ${inPrd} Imported to PRD`,
  };
}
