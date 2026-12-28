import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Who may change a client (client request): an Admin, the client's account
 * manager, or a project manager of one of its products — each over *their own*
 * client only, on the client screens (Edit Client, the client workspace, its
 * products and consultants). Tickets and CRs are untouched by this.
 *
 *  - Admin / account manager: the whole client, every product, assign / remove products.
 *  - Project manager: the client's own pages (Edit Client, workspace, default
 *    consultants) and the products they manage — not other products, and not
 *    assigning or removing one.
 *
 * Choosing who the account manager or project manager is stays an Admin's.
 * Plain functions, so the controller and services hold one rule.
 */

export type RightsActor = { id: string; clientId: string; roles: string[] };

export type ClientRights = {
  /** Edit Client, the workspace, the default consultants (and the money there). */
  client: boolean;
  /** Assign a product / remove one. */
  assignProducts: boolean;
  /** Every product of the client ('all'), else the client-product ids they manage. */
  products: 'all' | string[];
};

const NONE: ClientRights = { client: false, assignProducts: false, products: [] };
const ALL: ClientRights = { client: true, assignProducts: true, products: 'all' };

export const isTenantAdmin = (actor: RightsActor) => actor.roles.includes('Admin');

export async function clientRights(prisma: PrismaService, actor: RightsActor, companyId: string): Promise<ClientRights> {
  if (isTenantAdmin(actor)) return ALL;
  const company = await prisma.customerCompany.findFirst({
    where: { id: companyId, clientId: actor.clientId },
    select: { accountManagerId: true, products: { where: { productManagerId: actor.id }, select: { id: true } } },
  });
  if (!company) return NONE;
  if (company.accountManagerId === actor.id) return ALL;
  const managed = company.products.map((p) => p.id);
  return managed.length ? { client: true, assignProducts: false, products: managed } : NONE;
}

/** The client ids the actor holds rights over — the Clients list's Edit pencil. */
export async function clientsWithRights(prisma: PrismaService, actor: RightsActor): Promise<Set<string> | 'all'> {
  if (isTenantAdmin(actor)) return 'all';
  const [accounts, products] = await Promise.all([
    prisma.customerCompany.findMany({ where: { clientId: actor.clientId, accountManagerId: actor.id }, select: { id: true } }),
    prisma.customerCompanyProduct.findMany({
      where: { productManagerId: actor.id, customerCompany: { clientId: actor.clientId } },
      select: { customerCompanyId: true },
    }),
  ]);
  return new Set([...accounts.map((c) => c.id), ...products.map((p) => p.customerCompanyId)]);
}

const refuse = () =>
  new ForbiddenException("Only an Admin, or this client's account manager or project manager, can change this");

/** The client's own pages. `assign`: assigning / removing a product (Admin or account manager). */
export async function assertClientRights(prisma: PrismaService, actor: RightsActor, companyId: string, { assign = false } = {}) {
  if (isTenantAdmin(actor)) return ALL;
  const r = await clientRights(prisma, actor, companyId);
  if (assign ? !r.assignProducts : !r.client) throw refuse();
  return r;
}

/** One client product (a purchase row). `assign`: removing it. An unknown id passes — the service 404s. */
export async function assertProductRights(prisma: PrismaService, actor: RightsActor, cpId: string, { assign = false } = {}) {
  if (isTenantAdmin(actor)) return;
  const cp = await prisma.customerCompanyProduct.findFirst({
    where: { id: cpId, customerCompany: { clientId: actor.clientId } },
    select: { productManagerId: true, customerCompany: { select: { accountManagerId: true } } },
  });
  if (!cp) return;
  if (cp.customerCompany.accountManagerId === actor.id) return;
  if (!assign && cp.productManagerId === actor.id) return;
  throw refuse();
}

/**
 * A consultant cell — the client's default consultants (`productId` null) or a
 * product's. A Manager assigns consultants on every client already (client request).
 */
export async function assertConsultantRights(prisma: PrismaService, actor: RightsActor, companyId: string, productId: string | null | undefined) {
  if (isTenantAdmin(actor) || actor.roles.includes('Manager')) return;
  const r = await clientRights(prisma, actor, companyId);
  if (!productId) { if (r.client) return; throw refuse(); }
  if (r.products === 'all') return;
  if (r.products.length) {
    const cp = await prisma.customerCompanyProduct.findFirst({
      where: { id: { in: r.products }, customerCompanyId: companyId, productId }, select: { id: true },
    });
    if (cp) return;
  }
  throw refuse();
}

/** Same, by a stored consultant row. An unknown id passes — the service 404s. */
export async function assertConsultantRowRights(prisma: PrismaService, actor: RightsActor, ccId: string) {
  if (isTenantAdmin(actor) || actor.roles.includes('Manager')) return;
  const row = await prisma.customerConsultant.findFirst({ where: { id: ccId, clientId: actor.clientId }, select: { customerCompanyId: true, productId: true } });
  if (!row) return;
  await assertConsultantRights(prisma, actor, row.customerCompanyId, row.productId);
}

/** Holds rights over any client — the Edit Client page's "link an existing admin" picker. */
export async function assertAnyClientRights(prisma: PrismaService, actor: RightsActor) {
  const set = await clientsWithRights(prisma, actor);
  if (set !== 'all' && !set.size) throw refuse();
}
