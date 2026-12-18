// Shared types, option-list config, and badge styling for the Change Request module.
import type { QueryClient } from '@tanstack/react-query';
import api from '../../lib/api';

// Refresh every CR list/detail query (keys are prefixed with ['change-requests']).
export const invalidateChangeRequests = (qc: QueryClient) =>
  qc.invalidateQueries({ queryKey: ['change-requests'], refetchType: 'all' });

// ---- CR option store ----
export interface CrOption {
  id: string;
  listKey: string;
  value: string;
  label: string;
  parentValue?: string | null;
  sortOrder: number;
  isActive: boolean;
}

// React Query factory for one CR option list (kept under its own key prefix so
// invalidating change-request records doesn't refetch every dropdown).
// `customer` reads the same lists through the customer's own route
// (`api/my-change-requests/options`) — the staff one refuses them.
export const crOptionsQuery = (listKey: string, customer = false) => ({
  queryKey: ['cr-options', listKey, customer ? 'my' : 'staff'],
  queryFn: async () =>
    (await api.get(customer ? '/api/my-change-requests/options' : '/api/change-requests/options', { params: { listKey } })).data as CrOption[],
});

// The list registry now lives in the backend (option-lists/default-lists.ts)
// and is managed on the unified Option List screen.

// The Change Management stage pipeline — a fixed, ordered list (mirror of the
// backend change-stage.ts). Gating depends on the order: a stage must be
// completed before the next; no stage-jumping.
export const CHANGE_STAGES = [
  'Submission', 'Planning', 'Commercial', 'Implementation',
  'UAT', 'Release', 'Review', 'Close',
] as const;
export type ChangeStage = (typeof CHANGE_STAGES)[number];
export const CAB_STAGE: ChangeStage = 'Commercial';
export const CAB_TYPES = ['Major', 'Minor', 'Standard'];
export const stageIndex = (stage?: string | null) =>
  CHANGE_STAGES.indexOf((stage ?? 'Submission') as ChangeStage);

/**
 * A Free change skips Commercial only — it has its FSD at Planning (mirror of
 * the backend's `stagesFor`); a Commercial one, or one never reviewed, runs
 * every stage.
 */
export const FREE_STAGES: readonly ChangeStage[] = ['Submission', 'Planning', 'Implementation', 'UAT', 'Release', 'Review', 'Close'];

/**
 * Who handles a CR on the provider side (mirror of the backend's `handles`): an
 * Admin, its functional agent, and its FSD approval agent at Submission and
 * Planning only (client request).
 */
export const handlesCr = (
  cr: { functionalAgentUserId?: string | null; fsdAgentUserId?: string | null; stage?: string | null },
  user?: { id: string; roles: string[] } | null,
) => !!user && (
  user.roles.includes('Admin')
  || (!!cr.functionalAgentUserId && cr.functionalAgentUserId === user.id)
  || (!!cr.fsdAgentUserId && cr.fsdAgentUserId === user.id && ['Submission', 'Planning'].includes(cr.stage ?? 'Submission'))
);
/**
 * `hideCab`: Commercial is where the commercial amount is settled, and it
 * is hidden entirely from everyone on the provider's side but Admins (client
 * request) — their pipeline reads Submission › Planning › Implementation › …
 */
export const stagesFor = (billing?: string | null, hideCab = false): readonly ChangeStage[] =>
  billing === 'FREE' ? FREE_STAGES : hideCab ? CHANGE_STAGES.filter((s) => s !== CAB_STAGE) : CHANGE_STAGES;
/** The stage as a viewer may see it: a CR sitting at CAB reads as Planning to those it is hidden from. */
export const shownStage = (stage: string | null | undefined, hideCab = false) =>
  hideCab && stage === CAB_STAGE ? 'Planning' : stage ?? 'Submission';
/** Whether this provider-side viewer has the CAB stage hidden — everyone but Admins. */
export const hidesCab = (roles?: string[] | null) => !roles?.includes('Admin');
export const stageIndexIn = (stages: readonly string[], stage?: string | null) =>
  Math.max(0, stages.indexOf(stage ?? 'Submission'));

/** A customer approval on a commercial change. */
export interface CrApproval {
  id: string;
  kind: 'CHARGE' | 'FSD' | 'QUOTE';
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
  amount?: string | number | null;
  /** QUOTE: the agreed delivery date sent with the amount. */
  deliveryDate?: string | null;
  /** The provider's comment sent with it. */
  requestComment?: string | null;
  /** The customer's comment on their decision (approve or reject). */
  reason?: string | null;
  requestedAt: string;
  decidedAt?: string | null;
  decidedByName?: string | null;
}
export const APPROVAL_LABEL: Record<CrApproval['kind'], string> = {
  CHARGE: 'Acceptance of the charge',
  FSD: 'Functional specification',
  QUOTE: 'Commercial amount',
};
/** The newest request of a kind — its current state (rows come newest first or in any order). */
export const latestOf = (approvals: CrApproval[], kind: CrApproval['kind']) =>
  [...approvals].filter((a) => a.kind === kind).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))[0];
export const approvalTone = (status?: string | null) =>
  status === 'APPROVED' ? 'text-emerald-600 dark:text-emerald-400'
  : status === 'REJECTED' ? 'text-destructive'
  : status === 'PENDING' ? 'text-amber-600 dark:text-amber-400'
  : 'text-muted-foreground';
// `by` names who decided — the provider's screens pass the customer's name.
export const approvalText = (a?: CrApproval, by?: string | null) =>
  !a ? 'Not sent yet'
  : a.status === 'PENDING' ? 'Awaiting the customer'
  : a.status === 'APPROVED' ? `Approved${(by || a.decidedByName) ? ` by ${by || a.decidedByName}` : ''}`
  : a.status === 'REJECTED' ? `Rejected${(by || a.decidedByName) ? ` by ${by || a.decidedByName}` : ''}`
  : 'Withdrawn';

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'success' | 'outline';

// Values are human-readable option strings, so match on them directly; anything
// custom (admin-added) falls back to a neutral badge.
export const crStatusVariant = (s?: string | null): BadgeVariant => {
  switch (s) {
    case 'Completed':
    case 'Accepted':
    case 'Deployed': return 'success';
    case 'Approved':
    case 'Submitted for Authorisation':
    case 'Ready for Deployment': return 'default';
    case 'Rejected':
    case 'Cancelled': return 'destructive';
    case 'New':
    case 'Requested': return 'outline';
    default: return 'secondary';
  }
};

export const crPriorityVariant = (p?: string | null): BadgeVariant => {
  switch (p) {
    case 'Critical':
    case 'High': return 'destructive';
    case 'Medium': return 'secondary';
    default: return 'outline';
  }
};

// ---- record shapes ----
export interface ChangeRequestSummary {
  id: string;
  crNumber: string;
  title: string;
  customer?: string | null;
  projectName?: string | null;
  crType?: string | null;
  changeType?: string | null;
  changeOwner?: string | null;
  functionalAgentName?: string | null;
  fsdAgentName?: string | null;
  crCategory?: string | null;
  stage?: string | null;
  // CUSTOMER (raised for a client company) | INTERNAL (our own change, no customer)
  changeSource?: string | null;
  priority?: string | null;
  status: string;
  approvalStatus?: string | null;
  cabApprovalStatus?: string | null;
  crDate?: string | null;
  createdAt: string;
}

/**
 * The list screen's summary tiles. A fixed set, so the row of tiles doesn't grow
 * with every status an admin adds to the Status option list.
 *  - REJECTED: turned down — status Rejected / Cancelled, or the customer or CAB
 *    rejected it (the same rule `cr-limits.ts` uses to stop counting a CR).
 *  - COMPLETED: status Completed, or it has reached the final Close stage.
 *  - OPEN: everything else.
 *  - AWAITING (a subset of OPEN): waiting on the customer's approval, or sitting
 *    at Commercial with a CAB decision still to make.
 * Total = Open + Completed + Rejected / Cancelled.
 */
export type CrBucket = 'OPEN' | 'AWAITING' | 'COMPLETED' | 'REJECTED';

/**
 * The summary tiles' colours (client request — like the dashboard's), shared by
 * the provider's and the customer's Change Management lists: a light tint on the
 * tile and the count in the same colour.
 */
export type CrTileTone = 'indigo' | 'blue' | 'amber' | 'green' | 'red';
export const CR_TILE_TONE: Record<CrTileTone, { tile: string; value: string }> = {
  indigo: { tile: 'border-indigo-200 bg-indigo-50 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/30 dark:hover:bg-indigo-950/50', value: 'text-indigo-600 dark:text-indigo-400' },
  blue: { tile: 'border-blue-200 bg-blue-50 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/30 dark:hover:bg-blue-950/50', value: 'text-blue-600 dark:text-blue-400' },
  amber: { tile: 'border-amber-200 bg-amber-50 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/30 dark:hover:bg-amber-950/50', value: 'text-amber-600 dark:text-amber-400' },
  green: { tile: 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/30 dark:hover:bg-emerald-950/50', value: 'text-emerald-600 dark:text-emerald-400' },
  red: { tile: 'border-red-200 bg-red-50 hover:bg-red-100 dark:border-red-900 dark:bg-red-950/30 dark:hover:bg-red-950/50', value: 'text-red-600 dark:text-red-400' },
};

export function crBuckets(c: ChangeRequestSummary): CrBucket[] {
  if (c.status === 'Rejected' || c.status === 'Cancelled'
    || c.approvalStatus === 'REJECTED' || c.cabApprovalStatus === 'REJECTED') return ['REJECTED'];
  if (c.status === 'Completed' || c.stage === 'Close') return ['COMPLETED'];
  // Commercial is where the customer approves the amount — a change sitting
  // there is waiting on them (the internal CAB decision is gone, client request).
  const awaitingCab = c.stage === CAB_STAGE;
  return c.approvalStatus === 'PENDING' || awaitingCab ? ['OPEN', 'AWAITING'] : ['OPEN'];
}

// Customer-approval state shown on the provider's CR list.
export function crApprovalMeta(s?: string | null): { label: string; cls: string } {
  switch (s) {
    case 'PENDING': return { label: 'Awaiting customer', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30' };
    case 'APPROVED': return { label: 'Approved', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' };
    case 'REJECTED': return { label: 'Rejected', cls: 'bg-destructive/15 text-destructive border-destructive/30' };
    default: return { label: 'Not sent', cls: 'bg-muted text-muted-foreground border-border' };
  }
}

export interface ChangeRequest extends ChangeRequestSummary {
  customerCompanyId?: string | null;
  // Commercial flow
  billing?: 'COMMERCIAL' | 'FREE' | null;
  functionalAgentUserId?: string | null;
  fsdAgentUserId?: string | null;
  reviewedAt?: string | null;
  fsdComments?: string | null;
  commercialAmount?: string | number | null;
  agreedDeliveryDate?: string | null;
  /** The customer's "required by" from their New CR form — shown only (client request). */
  requiredByDate?: string | null;
  approvalStatus?: string | null;
  approvalReason?: string | null;
  description?: string | null;
  featureName?: string | null;
  // The client product it is on (null on older CRs), and its module.
  productId?: string | null;
  productName?: string | null;
  moduleId?: string | null;
  moduleName?: string | null;
  crCategory?: string | null;
  // Change Management (ITIL) — General section
  changeType?: string | null;
  changeGroup?: string | null;
  changeOwner?: string | null;
  subCategory?: string | null;
  impact?: string | null;
  servicesAffected?: string | null;
  comments?: string | null;
  stage?: string | null;
  changeCoordinator?: string | null;
  implementor?: string | null;
  lineManager?: string | null;
  reviewer?: string | null;
  changeApprover?: string | null;
  changeApproverUserId?: string | null;
  cabApprovalStatus?: string | null;
  cabReason?: string | null;
  stageNotes?: Record<string, string> | null;
  /** The Review stage is the customer's; acknowledging it closes the change. */
  customerReview?: string | null;
  customerReviewAt?: string | null;
  customerReviewByName?: string | null;
  reviewAcknowledgedAt?: string | null;
  requestedBy?: string | null;
  businessOwner?: string | null;
  functionalConsultant?: string | null;
  technicalConsultant?: string | null;
  projectManager?: string | null;
  crStartDate?: string | null;
  crEndDate?: string | null;
  targetReleaseDate?: string | null;
  expectedGoLiveDate?: string | null;
  // Business Requirement (Phase 2)
  requirementDetails?: string | null;
  objective?: string | null;
  reasonForCr?: string | null;
  benefitToCustomer?: string | null;
  // Blue Print (Phase 3)
  blueprintName?: string | null;
  blueprintVersionNumber?: string | null;
  blueprintPreparedBy?: string | null;
  blueprintReviewedBy?: string | null;
  blueprintApprovedBy?: string | null;
  blueprintApprovalDate?: string | null;
  blueprintRemarks?: string | null;
  // Impact Analysis (Phase 5)
  affectedModule?: string | null;
  affectedTables?: string | null;
  impactReports?: string | null;
  impactInterfaces?: string | null;
  impactForms?: string | null;
  impactWorkflow?: string | null;
  masterData?: string | null;
  authorizations?: string | null;
  performance?: string | null;
  risk?: string | null;
  estimatedHours?: number | string | null;
  complexity?: string | null;
  // Development Details (Phase 6)
  developer?: string | null;
  developmentStatus?: string | null;
  developmentStartDate?: string | null;
  completionDate?: string | null;
  transportNumber?: string | null;
  gitRepository?: string | null;
  buildNumber?: string | null;
  // Testing (Phase 7)
  testCase?: string | null;
  testingPerson?: string | null;
  testingStatus?: string | null;
  uatPerformedBy?: string | null;
  defectCount?: number | null;
  retest?: string | null;
  testApproval?: string | null;
  // Deployment (Phase 8)
  deploymentPlan?: string | null;
  goLiveChecklist?: string | null;
  rollbackPlan?: string | null;
  transportList?: string | null;
  deploymentDate?: string | null;
  supportWindow?: string | null;
  updatedAt: string;
}

// API returns ISO datetimes; DateField and <input> want "YYYY-MM-DD".
export const dateVal = (v?: string | null) => (v ? v.slice(0, 10) : '');
export const fmtDate = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');

/** A client product a CR may be raised on, with its modules (New CR forms). */
export interface CrProductOption {
  id: string;
  name: string;
  modules: { id: string; name: string }[];
  /** Every module switched off for this client: listed greyed, not pickable (client request). */
  inactiveForClient?: boolean;
}
