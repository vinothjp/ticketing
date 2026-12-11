// The Change Management stage pipeline. A fixed, ordered list — gating depends on
// the known order (a stage must be completed before the next; no stage-jumping).
// Mirrored on the frontend in pages/change-requests/changeRequestMeta.ts.
export const CHANGE_STAGES = [
  'Submission',
  'Planning',
  'Commercial',
  'Implementation',
  'UAT',
  'Release',
  'Review',
  'Close',
] as const;

export type ChangeStage = (typeof CHANGE_STAGES)[number];

// The stage at which CAB sign-off is evaluated, and the change types that require it.
// Emergency changes are exempt from CAB approval.
export const CAB_STAGE: ChangeStage = 'Commercial';
export const CAB_TYPES = ['Major', 'Minor', 'Standard'];

export const stageIndex = (stage?: string | null): number =>
  CHANGE_STAGES.indexOf((stage ?? 'Submission') as ChangeStage);

/**
 * A Free change skips Commercial only (client request): it has its FSD at
 * Planning like a commercial one, then goes to Implementation once an Admin
 * picks the functional agent. A Commercial change — and an older one never
 * reviewed (`billing` null) — runs every stage.
 */
export const FREE_STAGES: readonly ChangeStage[] = ['Submission', 'Planning', 'Implementation', 'UAT', 'Release', 'Review', 'Close'];
export const stagesFor = (billing?: string | null): readonly ChangeStage[] =>
  billing === 'FREE' ? FREE_STAGES : CHANGE_STAGES;

/** The stages the FSD approval agent works (client request) — nothing after Planning. */
export const FSD_AGENT_STAGES: readonly string[] = ['Submission', 'Planning'];

export const BILLING = ['COMMERCIAL', 'FREE'] as const;
export const APPROVAL_KINDS = ['CHARGE', 'FSD', 'QUOTE'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export const CR_TASK_STATUSES = ['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED'] as const;
