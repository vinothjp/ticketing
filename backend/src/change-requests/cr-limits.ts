import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Blocks a customer CR its client's contract does not allow — the "CR
 * applicable" and "Max CRs per month" contract services set on the client
 * screens. A CR records the client product it is on (client request), so:
 *  - one shared contract, or an Implementation client → the client-level
 *    settings, counted across all the client's CRs;
 *  - per-product contracts → that product's own CR applicable / Max CRs per
 *    month, counted over that client's CRs on the same product;
 *  - an older CR with no product, on per-product contracts → the client's
 *    products together: covered if any product says so, the limit the sum of
 *    those products' limits (any one left blank means no limit).
 *
 * A CR stops counting once it is turned down — its status Rejected or Cancelled,
 * or rejected by the customer or the CAB. Internal changes never count. The month
 * is the one the CR was *created* in: `crDate` is editable and could be
 * back-dated around a full month. "Max hours per CR" only makes a CR chargeable,
 * so it blocks nothing here.
 *
 * Plain functions over Prisma, like `customer-companies/module-switch.ts`.
 */

export interface CrLimitState {
  changeSource: string;
  customerCompanyId: string | null;
  productId?: string | null;
  status: string;
  approvalStatus: string;
  cabApprovalStatus: string;
}

const TURNED_DOWN_STATUSES = ['rejected', 'cancelled'];

/** Every CR the monthly limit ignores — the query twin of `countsTowardLimit`. */
const NOT_COUNTED: Prisma.ChangeRequestWhereInput = {
  OR: [
    ...TURNED_DOWN_STATUSES.map((s) => ({ status: { equals: s, mode: 'insensitive' as const } })),
    { approvalStatus: 'REJECTED' },
    { cabApprovalStatus: 'REJECTED' },
  ],
};

export function countsTowardLimit(cr: CrLimitState) {
  if (cr.changeSource === 'INTERNAL' || !cr.customerCompanyId) return false;
  if (TURNED_DOWN_STATUSES.includes(cr.status.trim().toLowerCase())) return false;
  return cr.approvalStatus !== 'REJECTED' && cr.cabApprovalStatus !== 'REJECTED';
}

/**
 * Whether a client's contract covers CRs, and how many a month (null = no
 * limit). `perProduct` says the limit is counted per product.
 */
async function crTerms(prisma: PrismaService, clientId: string, customerCompanyId: string, productId?: string | null) {
  const company = await prisma.customerCompany.findFirst({
    where: { id: customerCompanyId, clientId },
    select: {
      name: true, clientType: true, contractScope: true, contractCrApplicable: true, contractCrMaxPerMonth: true,
      products: { select: { productId: true, amcCrApplicable: true, amcCrMaxPerMonth: true, product: { select: { name: true } } } },
    },
  });
  if (!company) return null;
  // An Implementation client has no contract, but keeps its contract services at
  // client level — the same columns a shared contract uses.
  if (company.contractScope === 'CUSTOMER' || company.clientType !== 'AMC') {
    return { name: company.name, applicable: company.contractCrApplicable, maxPerMonth: company.contractCrMaxPerMonth, perProduct: false };
  }
  if (productId) {
    const p = company.products.find((x) => x.productId === productId);
    return {
      name: `${company.name} (${p?.product.name ?? 'this product'})`,
      applicable: !!p?.amcCrApplicable,
      maxPerMonth: p?.amcCrMaxPerMonth ?? null,
      perProduct: true,
    };
  }
  const covered = company.products.filter((p) => p.amcCrApplicable);
  return {
    name: company.name,
    applicable: covered.length > 0,
    maxPerMonth: covered.some((p) => p.amcCrMaxPerMonth == null)
      ? null
      : covered.reduce((sum, p) => sum + (p.amcCrMaxPerMonth ?? 0), 0),
    perProduct: false,
  };
}

/**
 * Refuse a CR its client's contract does not allow. Runs only when the CR
 * *starts* counting — raised, moved to another client, switched from internal,
 * or brought back from rejected/cancelled — so editing any other field of a CR
 * raised before a limit was lowered is never refused retroactively.
 */
export async function assertCrWithinContract(
  prisma: PrismaService,
  clientId: string,
  before: CrLimitState | null,
  after: CrLimitState,
  opts: { createdAt: Date; excludeId?: string },
) {
  if (!countsTowardLimit(after)) return;
  if (
    before && countsTowardLimit(before)
    && before.customerCompanyId === after.customerCompanyId
    && (before.productId ?? null) === (after.productId ?? null)
  ) return;

  const terms = await crTerms(prisma, clientId, after.customerCompanyId!, after.productId);
  if (!terms) return;
  if (!terms.applicable) {
    throw new BadRequestException(`CRs are not covered by ${terms.name}'s contract.`);
  }
  if (terms.maxPerMonth == null) return;

  const from = new Date(opts.createdAt.getFullYear(), opts.createdAt.getMonth(), 1);
  const to = new Date(opts.createdAt.getFullYear(), opts.createdAt.getMonth() + 1, 1);
  const used = await prisma.changeRequest.count({
    where: {
      clientId,
      customerCompanyId: after.customerCompanyId,
      ...(terms.perProduct ? { productId: after.productId } : {}),
      changeSource: { not: 'INTERNAL' },
      createdAt: { gte: from, lt: to },
      ...(opts.excludeId ? { id: { not: opts.excludeId } } : {}),
      NOT: NOT_COUNTED,
    },
  });
  if (used >= terms.maxPerMonth) {
    const month = from.toLocaleString('en-GB', { month: 'long', year: 'numeric' });
    throw new BadRequestException(
      `${terms.name}'s contract allows ${terms.maxPerMonth} CR${terms.maxPerMonth === 1 ? '' : 's'} a month, and ${month}'s are used up.`,
    );
  }
}
