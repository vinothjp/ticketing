import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { teamIds } from '../tickets/team-scope';

/**
 * Whose tickets a staff member plans (client request, 2026-12-29) — plain
 * functions so the planner, `TasksService.create` and the ticket write guard
 * (`TeamViewerInterceptor`) share one rule without a module cycle.
 *
 * Besides an Admin (every ticket) and the ticket's agent / functional lead
 * (who may always add tasks), three people plan a ticket's work and may add
 * its tasks: the **account manager** of its client, the **project manager** of
 * its client product, and a **Manager** whose team (Employee Master reporting
 * line, every level) holds the ticket.
 */

/** The (client, product) pairs this user is project manager of, and the clients they are account manager of. */
async function managed(prisma: PrismaService, clientId: string, userId: string) {
  const [accounts, products] = await Promise.all([
    prisma.customerCompany.findMany({ where: { clientId, accountManagerId: userId }, select: { id: true } }),
    prisma.customerCompanyProduct.findMany({
      where: { productManagerId: userId, customerCompany: { clientId } },
      select: { customerCompanyId: true, productId: true },
    }),
  ]);
  return { accounts: accounts.map((a) => a.id), products };
}

/**
 * The tickets the Tickets list's planner offers a non-Admin: theirs as agent
 * or functional lead (the client product's primary Functional consultant for
 * that module / the whole product), their clients' as account manager, their
 * client products' as project manager, and their team's as a Manager.
 */
export async function plannerTicketWhere(
  prisma: PrismaService, clientId: string, userId: string,
): Promise<{ where: Prisma.TicketWhereInput; team: string[] }> {
  const [heads, { accounts, products }, team] = await Promise.all([
    prisma.customerConsultant.findMany({
      where: { clientId, userId, track: 'FUNCTIONAL', isPrimary: true, productId: { not: null } },
      select: { customerCompanyId: true, productId: true, moduleId: true },
    }),
    managed(prisma, clientId, userId),
    teamIds(prisma, clientId, userId),
  ]);
  const or: Prisma.TicketWhereInput[] = [
    { technicians: { some: { userId } } },
    ...heads.map((h) => ({ customerCompanyId: h.customerCompanyId, productId: h.productId, ...(h.moduleId && { moduleId: h.moduleId }) })),
    ...(accounts.length ? [{ customerCompanyId: { in: accounts } }] : []),
    ...products.map((p) => ({ customerCompanyId: p.customerCompanyId, productId: p.productId })),
    ...(team.length ? [{ technicians: { some: { userId: { in: team } } } }] : []),
  ];
  return { where: { OR: or }, team };
}

/**
 * May this user add tasks to the ticket as one who plans its work — its
 * client's account manager, its client product's project manager, or a
 * Manager over someone holding it? (The agent, functional lead and Admins
 * already may; this is the extra door.)
 */
export async function plansTicket(
  prisma: PrismaService, clientId: string,
  t: { id: string; customerCompanyId: string | null; productId: string | null },
  userId: string,
): Promise<boolean> {
  if (t.customerCompanyId) {
    const { accounts, products } = await managed(prisma, clientId, userId);
    if (accounts.includes(t.customerCompanyId)) return true;
    if (t.productId && products.some((p) => p.customerCompanyId === t.customerCompanyId && p.productId === t.productId)) return true;
  }
  const team = await teamIds(prisma, clientId, userId);
  if (!team.length) return false;
  return !!(await prisma.ticketTechnician.findFirst({ where: { ticketId: t.id, userId: { in: team } }, select: { id: true } }));
}
