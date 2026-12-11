import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * A change request's audit history (`ChangeRequestActivity`), shown to the
 * customer at the foot of their CR screen. Plain functions over Prisma, like
 * `cr-limits.ts`, so the ticket side can write the first entry too.
 */

const logger = new Logger('ChangeRequestActivity');

/** The fields a customer sees on their CR screen — the New Change Request form's. */
export const CUSTOMER_FIELDS = {
  title: 'Title',
  description: 'Description',
  priority: 'Priority',
  changeType: 'Change type',
  changeGroup: 'Change group',
  crType: 'CR type',
  projectName: 'Project',
  moduleName: 'Module',
  objective: 'Objective',
  reasonForCr: 'Reason for the change',
  benefitToCustomer: 'Benefit to the customer',
} as const;

/**
 * What a customer reads of a CR: those fields plus where it stands. Holds the
 * rest of the record (CAB notes, impact analysis, development detail) back on
 * the server rather than only hiding it on screen.
 */
export const CUSTOMER_SELECT = {
  id: true,
  crNumber: true,
  title: true,
  description: true,
  priority: true,
  changeType: true,
  changeGroup: true,
  crType: true,
  projectName: true,
  productName: true,
  moduleName: true,
  // The Business Requirement tab, shown read-only to the customer (client request).
  requirementDetails: true,
  objective: true,
  reasonForCr: true,
  benefitToCustomer: true,
  stage: true,
  status: true,
  approvalStatus: true,
  approvalReason: true,
  createdByName: true,
  createdAt: true,
  // The commercial flow: what was decided, who works it, the quote, and every
  // approval asked of the customer (newest first).
  billing: true,
  reviewedAt: true,
  functionalAgentName: true,
  fsdAgentName: true,
  fsdComments: true,
  commercialAmount: true,
  // The Implementation schedule and estimate — shown to the customer (client request).
  // The customer's own review (Review stage) and when it was acknowledged.
  customerReview: true,
  uatStartedAt: true,
  uatClosedAt: true,
  customerReviewAt: true,
  reviewAcknowledgedAt: true,
  crStartDate: true,
  crEndDate: true,
  estimatedHours: true,
  agreedDeliveryDate: true,
  requiredByDate: true,
  // The Release stage's record — shown to the customer too (client request).
  deploymentPlan: true,
  goLiveChecklist: true,
  rollbackPlan: true,
  transportList: true,
  deploymentDate: true,
  supportWindow: true,
  approvals: {
    select: { id: true, kind: true, status: true, amount: true, deliveryDate: true, requestComment: true, reason: true, requestedAt: true, decidedAt: true, decidedByName: true },
    orderBy: { requestedAt: 'desc' },
  },
} satisfies Prisma.ChangeRequestSelect;

export interface CrActivityInput {
  clientId: string;
  changeRequestId: string;
  actorUserId?: string | null;
  type: string;
  summary: string;
  meta?: Record<string, unknown>;
}

/** Record an entry, naming the actor by full name. Never throws: a history entry must not undo the change it records. */
/** A Completed CR task / a Fixed UAT defect taken back to work, with its reason (client request). */
export const TASK_REOPENED = 'TASK_REOPENED';
export const DEFECT_REOPENED = 'DEFECT_REOPENED';

/** The reopen reasons on a CR's tasks or defects, keyed by the item's id (from `meta[key]`), oldest first. */
export async function reopensBy(prisma: PrismaService, changeRequestId: string, type: string, key: 'taskId' | 'defectId') {
  const rows = await prisma.changeRequestActivity.findMany({
    where: { changeRequestId, type }, orderBy: { createdAt: 'asc' },
    select: { actorName: true, createdAt: true, meta: true },
  });
  const out = new Map<string, { reason: string; actorName: string | null; createdAt: Date }[]>();
  for (const r of rows) {
    const m = (r.meta ?? {}) as Record<string, string>;
    if (!m[key]) continue;
    out.set(m[key], [...(out.get(m[key]) ?? []), { reason: m.reason ?? '', actorName: r.actorName, createdAt: r.createdAt }]);
  }
  return out;
}

export async function logCrActivity(prisma: PrismaService, entry: CrActivityInput) {
  try {
    const actor = entry.actorUserId
      ? await prisma.user.findUnique({ where: { id: entry.actorUserId }, select: { name: true, username: true } })
      : null;
    await prisma.changeRequestActivity.create({
      data: {
        clientId: entry.clientId,
        changeRequestId: entry.changeRequestId,
        actorUserId: entry.actorUserId ?? null,
        actorName: actor ? actor.name?.trim() || actor.username : null,
        type: entry.type,
        summary: entry.summary,
        meta: (entry.meta ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  } catch (err) {
    logger.error(`Failed to record "${entry.type}" on change request ${entry.changeRequestId}`, err instanceof Error ? err.stack : String(err));
  }
}

/** Which customer-visible fields an update actually changed, by label. */
export function changedCustomerFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  const norm = (v: unknown) => (v == null ? '' : String(v).trim());
  return (Object.keys(CUSTOMER_FIELDS) as (keyof typeof CUSTOMER_FIELDS)[])
    .filter((k) => k in after && norm(after[k]) !== norm(before[k]))
    .map((k) => CUSTOMER_FIELDS[k]);
}
