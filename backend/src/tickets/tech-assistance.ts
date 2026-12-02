// Technical Assistance Categories (client request): who the functional and the
// technical people of a ticket are. Plain functions over Prisma, so tickets,
// tasks and the tech-assistance module share one rule without a module cycle.
//
// Everything here applies only while the organization's switch
// (`Client.techAssistanceEnabled`) is on.

import type { PrismaService } from '../prisma/prisma.service';

export const TECH_CATEGORY_LIST = 'technicalAssistanceCategory';
export const TECH_OPEN = 'OPEN';
export const TECH_COMPLETED = 'COMPLETED';

export interface TicketScope {
  customerCompanyId: string | null;
  productId: string | null;
  moduleId: string | null;
}

export async function techAssistanceEnabled(prisma: PrismaService, clientId: string): Promise<boolean> {
  const org = await prisma.client.findUnique({ where: { id: clientId }, select: { techAssistanceEnabled: true } });
  return !!org?.techAssistanceEnabled;
}

/** The tenant's categories, value → label, active ones only unless asked. */
export async function categoryLabels(
  prisma: PrismaService, clientId: string, includeInactive = false,
): Promise<Map<string, string>> {
  const rows = await prisma.picklistOption.findMany({
    where: { clientId, listKey: TECH_CATEGORY_LIST, ...(includeInactive ? {} : { isActive: true }) },
    orderBy: { sortOrder: 'asc' },
    select: { value: true, label: true },
  });
  return new Map(rows.map((r) => [r.value, r.label || r.value]));
}

/**
 * The categories a ticket may ask for: the product's (Products screen), and —
 * for a client's ticket — only those also ticked for that client on its client
 * product screen. An internal ticket has no client, so the product's alone.
 */
export async function applicableCategories(
  prisma: PrismaService, clientId: string, t: TicketScope,
): Promise<string[]> {
  if (!t.productId) return [];
  const product = await prisma.product.findFirst({ where: { id: t.productId, clientId }, select: { techCategories: true } });
  if (!product) return [];
  if (!t.customerCompanyId) return product.techCategories;
  const cp = await prisma.customerCompanyProduct.findFirst({
    where: { customerCompanyId: t.customerCompanyId, productId: t.productId },
    select: { techCategories: true },
  });
  const ticked = new Set(cp?.techCategories ?? []);
  return product.techCategories.filter((c) => ticked.has(c));
}

/** Ids → the active internal staff among them, keeping the given order. */
async function activeStaff(prisma: PrismaService, clientId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const users = await prisma.user.findMany({
    where: { id: { in: unique }, clientId, isActive: true, customerCompanyId: null },
    select: { id: true },
  });
  const ok = new Set(users.map((u) => u.id));
  return unique.filter((id) => ok.has(id));
}

/**
 * The functional consultants of a ticket's product, in priority order: the
 * client's rows for this product (the module's when the product is assigned per
 * module, else the whole-product ones), then the client's default consultants,
 * then the Products screen's list. Within each, the primary leads. The first
 * one is the head, who owns the ticket.
 */
export async function functionalTeam(
  prisma: PrismaService, clientId: string, t: TicketScope,
): Promise<string[]> {
  if (!t.productId) return [];
  const product = await prisma.product.findFirst({
    where: { id: t.productId, clientId },
    select: { consultantMode: true },
  });
  if (!product) return [];
  const byModule = product.consultantMode === 'MODULES';
  const moduleId = byModule ? t.moduleId : null;

  const ids: string[] = [];
  if (t.customerCompanyId) {
    const rows = await prisma.customerConsultant.findMany({
      where: { clientId, customerCompanyId: t.customerCompanyId, track: 'FUNCTIONAL' },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      select: { userId: true, productId: true, moduleId: true },
    });
    // A per-module product with no module on the ticket has no module rows to read.
    if (!byModule || moduleId) {
      ids.push(...rows.filter((r) => r.productId === t.productId && r.moduleId === moduleId).map((r) => r.userId));
    }
    ids.push(...rows.filter((r) => !r.productId && !r.moduleId).map((r) => r.userId));
  }
  const catalogue = byModule
    ? moduleId
      ? await prisma.moduleConsultant.findMany({
          where: { moduleId, track: 'FUNCTIONAL', module: { productId: t.productId } },
          orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
          select: { userId: true },
        })
      : []
    : await prisma.productConsultant.findMany({
        where: { productId: t.productId, track: 'FUNCTIONAL' },
        orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
        select: { userId: true },
      });
  ids.push(...catalogue.map((r) => r.userId));
  return activeStaff(prisma, clientId, ids);
}

/**
 * The functional head of a ticket — who owns it (client request): the primary
 * Functional consultant on the client's own product page, on the ticket's
 * module row (the whole-product row when the product is assigned as a whole).
 * Deliberately no fallback to the client's default consultants or the Products
 * screen: with nobody there the ticket is left unassigned for the project
 * manager. An internal ticket has no client page, so it reads the Products
 * screen's row the same way. Inactive people are skipped.
 */
export async function functionalHead(
  prisma: PrismaService, clientId: string, t: TicketScope,
): Promise<string | null> {
  if (!t.productId) return null;
  const product = await prisma.product.findFirst({
    where: { id: t.productId, clientId },
    select: { consultantMode: true },
  });
  if (!product) return null;
  const moduleId = product.consultantMode === 'MODULES' ? t.moduleId : null;
  if (product.consultantMode === 'MODULES' && !moduleId) return null;
  const rows = t.customerCompanyId
    ? await prisma.customerConsultant.findMany({
        where: { clientId, customerCompanyId: t.customerCompanyId, productId: t.productId, moduleId, track: 'FUNCTIONAL' },
        orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
        select: { userId: true },
      })
    : moduleId
      ? await prisma.moduleConsultant.findMany({
          where: { moduleId, track: 'FUNCTIONAL', module: { productId: t.productId } },
          orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
          select: { userId: true },
        })
      : await prisma.productConsultant.findMany({
          where: { productId: t.productId, track: 'FUNCTIONAL' },
          orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
          select: { userId: true },
        });
  const [head] = await activeStaff(prisma, clientId, rows.map((r) => r.userId));
  return head ?? null;
}

/**
 * Every functional consultant of the product, whatever the module — who a
 * functional *task* may be given to ("himself or another functional
 * consultant"). The ticket itself stays with its module's head.
 */
export async function functionalPool(
  prisma: PrismaService, clientId: string, t: TicketScope,
): Promise<string[]> {
  if (!t.productId) return [];
  const [clientRows, productRows, moduleRows, own] = await Promise.all([
    t.customerCompanyId
      ? prisma.customerConsultant.findMany({
          where: {
            clientId, customerCompanyId: t.customerCompanyId, track: 'FUNCTIONAL',
            OR: [{ productId: t.productId }, { productId: null }],
          },
          select: { userId: true },
        })
      : Promise.resolve([] as { userId: string }[]),
    prisma.productConsultant.findMany({ where: { productId: t.productId, track: 'FUNCTIONAL' }, select: { userId: true } }),
    prisma.moduleConsultant.findMany({ where: { track: 'FUNCTIONAL', module: { productId: t.productId } }, select: { userId: true } }),
    functionalTeam(prisma, clientId, t),
  ]);
  return activeStaff(prisma, clientId, [...own, ...[...clientRows, ...productRows, ...moduleRows].map((r) => r.userId)]);
}

/**
 * The technical consultants of one category for a ticket: the client product's
 * own list, then the product's. The first is the head of that category.
 */
export async function categoryTeam(
  prisma: PrismaService, clientId: string, t: TicketScope, category: string,
): Promise<string[]> {
  if (!t.productId) return [];
  const [own, base] = await Promise.all([
    t.customerCompanyId
      ? prisma.customerTechConsultant.findMany({
          where: { clientId, customerCompanyId: t.customerCompanyId, productId: t.productId, category },
          orderBy: { sortOrder: 'asc' },
          select: { userId: true },
        })
      : Promise.resolve([] as { userId: string }[]),
    prisma.productTechConsultant.findMany({
      where: { productId: t.productId, category, product: { clientId } },
      orderBy: { sortOrder: 'asc' },
      select: { userId: true },
    }),
  ]);
  return activeStaff(prisma, clientId, [...own, ...base].map((r) => r.userId));
}

/**
 * Who a task under a category may be given to: that category's consultants plus
 * the product's technical-track consultants (the client's and the Products
 * screen's) — "the technical team member who is going to work on it".
 */
export async function technicalTaskTeam(
  prisma: PrismaService, clientId: string, t: TicketScope, category: string,
): Promise<string[]> {
  if (!t.productId) return [];
  const [team, clientRows, productRows, moduleRows] = await Promise.all([
    categoryTeam(prisma, clientId, t, category),
    t.customerCompanyId
      ? prisma.customerConsultant.findMany({
          where: {
            clientId, customerCompanyId: t.customerCompanyId, track: 'TECHNICAL',
            OR: [{ productId: t.productId }, { productId: null }],
          },
          select: { userId: true },
        })
      : Promise.resolve([] as { userId: string }[]),
    prisma.productConsultant.findMany({ where: { productId: t.productId, track: 'TECHNICAL' }, select: { userId: true } }),
    prisma.moduleConsultant.findMany({ where: { track: 'TECHNICAL', module: { productId: t.productId } }, select: { userId: true } }),
  ]);
  return activeStaff(prisma, clientId, [...team, ...[...clientRows, ...productRows, ...moduleRows].map((r) => r.userId)]);
}
