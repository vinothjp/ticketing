import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { productOffForClient } from '../customer-companies/module-switch';

/**
 * The client product a change request is on (client request). Plain functions
 * over Prisma, like `cr-limits.ts`.
 */

export interface CrProductOption {
  id: string;
  name: string;
  modules: { id: string; name: string }[];
  /** Every module switched off for this client: listed greyed on the forms, refused on create. */
  inactiveForClient: boolean;
}

/**
 * The products a client may raise a CR on: their active products, less those
 * every module of which is switched off for them, whose contract has CR
 * applicable on — the product's own setting on per-product contracts, the
 * client-level one for a shared contract or an Implementation client.
 */
export async function crProductsFor(prisma: PrismaService, clientId: string, customerCompanyId: string): Promise<CrProductOption[]> {
  const company = await prisma.customerCompany.findFirst({
    where: { id: customerCompanyId, clientId },
    select: { clientType: true, contractScope: true, contractCrApplicable: true },
  });
  if (!company) return [];
  const perProduct = company.clientType === 'AMC' && company.contractScope !== 'CUSTOMER';
  if (!perProduct && !company.contractCrApplicable) return [];
  const links = await prisma.customerCompanyProduct.findMany({
    where: { customerCompanyId, status: 'ACTIVE', ...(perProduct ? { amcCrApplicable: true } : {}) },
    select: { productId: true, inactiveModuleIds: true, switchedOff: true },
  });
  if (!links.length) return [];
  const link = new Map(links.map((l) => [l.productId, l]));
  const products = await prisma.product.findMany({
    where: { clientId, isActive: true, id: { in: links.map((l) => l.productId) } },
    orderBy: [{ sortOrder: 'asc' }],
    select: { id: true, name: true, modules: { select: { id: true, name: true }, orderBy: [{ sortOrder: 'asc' }] } },
  });
  // A product with every module switched off stays listed, flagged, so the
  // forms grey it with the reason (client request); `resolveCrProduct` refuses it.
  return products.map((p) => {
    const l = link.get(p.id);
    return {
      ...p,
      inactiveForClient: productOffForClient(p.modules.map((m) => m.id), l?.inactiveModuleIds ?? [], !!l?.switchedOff),
      modules: p.modules.filter((m) => !l?.inactiveModuleIds.includes(m.id)),
    };
  });
}

/**
 * Checks a product picked on a New CR form against what the client
 * may raise one on, and returns the names to store beside the ids.
 */
export async function resolveCrProduct(
  prisma: PrismaService, clientId: string, customerCompanyId: string, productId: string,
) {
  const product = (await crProductsFor(prisma, clientId, customerCompanyId)).find((p) => p.id === productId);
  if (!product) throw new BadRequestException("Pick one of the client's products that has CRs applicable");
  if (product.inactiveForClient) {
    throw new BadRequestException(`${product.name} is inactive for this client — every one of its modules is switched off.`);
  }
  // A CR records no module (client request).
  return { productId: product.id, productName: product.name, moduleId: null, moduleName: null };
}

/**
 * Who may be a CR's functional agent: the client's own Functional consultants
 * for its product — every live module's rows for a product assigned per module
 * (a CR records no module), the whole-product row otherwise. With
 * nobody there, the client's default Functional consultants. Primary first;
 * active staff only.
 */
export async function crAgentCandidates(
  prisma: PrismaService, clientId: string,
  cr: { customerCompanyId: string | null; productId: string | null; moduleId: string | null },
  /** `null` = every track — the task assignee list (client request); else the one track. */
  track: string | null = 'FUNCTIONAL',
) {
  if (!cr.customerCompanyId || !cr.productId) return null; // older CR — any staff member
  const product = await prisma.product.findFirst({ where: { id: cr.productId, clientId }, select: { consultantMode: true } });
  const perModule = product?.consultantMode === 'MODULES';
  const base = { clientId, customerCompanyId: cr.customerCompanyId, ...(track ? { track } : {}) };
  const order = [{ isPrimary: 'desc' as const }, { createdAt: 'asc' as const }];
  // A CR records no module (client request): every module's consultants, less
  // the modules switched off for this client (a person also on a live module
  // stays, through that row) — even on an older CR that still carries one.
  const off = perModule
    ? (await prisma.customerCompanyProduct.findFirst({
      where: { customerCompanyId: cr.customerCompanyId, productId: cr.productId },
      select: { inactiveModuleIds: true },
    }))?.inactiveModuleIds ?? []
    : [];
  let rows = await prisma.customerConsultant.findMany({
    where: {
      ...base, productId: cr.productId,
      moduleId: perModule ? { not: null, notIn: off } : null,
    },
    orderBy: order,
    select: { userId: true },
  });
  if (!rows.length) {
    rows = await prisma.customerConsultant.findMany({
      where: { ...base, productId: null, moduleId: null }, orderBy: order, select: { userId: true },
    });
  }
  const ids = [...new Set(rows.map((r) => r.userId))];
  if (!ids.length) return [];
  const users = await prisma.user.findMany({
    where: { id: { in: ids }, clientId, customerCompanyId: null, isActive: true },
    select: { id: true, name: true, username: true },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return ids.map((id) => byId.get(id)).filter((u): u is NonNullable<typeof u> => !!u);
}

/**
 * Who may be given a CR task (client request): the client's own Functional
 * consultants for the CR's product, then its Technical ones — each track read
 * like the functional agent's list, with the same fallback to the client's
 * default consultants of that track — plus the functional agent. `null` for an
 * older CR with no product: any staff member.
 */
export async function crTaskAssignees(
  prisma: PrismaService, clientId: string,
  cr: { customerCompanyId: string | null; productId: string | null; moduleId: string | null; functionalAgentUserId: string | null },
) {
  const functional = await crAgentCandidates(prisma, clientId, cr, 'FUNCTIONAL');
  if (!functional) return null;
  const technical = (await crAgentCandidates(prisma, clientId, cr, 'TECHNICAL')) ?? [];
  const list = [...functional, ...technical.filter((t) => !functional.some((f) => f.id === t.id))];
  if (cr.functionalAgentUserId && !list.some((u) => u.id === cr.functionalAgentUserId)) {
    const agent = await prisma.user.findFirst({
      where: { id: cr.functionalAgentUserId, clientId, customerCompanyId: null, isActive: true },
      select: { id: true, name: true, username: true },
    });
    if (agent) list.unshift(agent);
  }
  return list;
}
