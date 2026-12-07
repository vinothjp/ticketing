import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * A manager's line (client request): everyone reporting to them through
 * `User.managerId`, directly or indirectly. It follows the Employee Master's
 * Manager field alone, so it needs no role. Plain functions in their own file so
 * tickets, search and the team screen share one rule without a module cycle.
 */

export type TeamMember = {
  id: string;
  username: string;
  name: string | null;
  employeeId: string | null;
  department: string | null;
  designation: string | null;
  isActive: boolean;
  managerId: string | null;
  /** 1 = reports to the viewer directly, 2 = to one of those, and so on. */
  depth: number;
};

/** Everyone below `userId`, depth-first, so the list already reads as a tree. */
export async function teamBelow(prisma: PrismaService, clientId: string, userId: string): Promise<TeamMember[]> {
  const staff = await prisma.user.findMany({
    where: { clientId, customerCompanyId: null },
    select: {
      id: true, username: true, name: true, employeeId: true, department: true,
      designation: true, isActive: true, managerId: true,
    },
  });
  const byManager = new Map<string, typeof staff>();
  for (const u of staff) {
    if (!u.managerId) continue;
    byManager.set(u.managerId, [...(byManager.get(u.managerId) ?? []), u]);
  }
  const label = (u: { name: string | null; username: string }) => u.name?.trim() || u.username;
  const out: TeamMember[] = [];
  // The viewer is seeded as seen, so a loop in the manager chain can't recurse.
  const seen = new Set([userId]);
  const walk = (managerId: string, depth: number) => {
    const reports = [...(byManager.get(managerId) ?? [])].sort((a, b) => label(a).localeCompare(label(b)));
    for (const r of reports) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({ ...r, depth });
      walk(r.id, depth + 1);
    }
  };
  walk(userId, 1);
  return out;
}

export async function teamIds(prisma: PrismaService, clientId: string, userId: string): Promise<string[]> {
  return (await teamBelow(prisma, clientId, userId)).map((m) => m.id);
}

/** The live tickets a team is working: held by one of them, or carrying one of their tasks. */
export function teamTicketWhere(ids: string[]): Prisma.TicketWhereInput {
  return {
    approvalStatus: { in: ['NONE', 'APPROVED'] },
    OR: [
      { technicians: { some: { userId: { in: ids } } } },
      { tasks: { some: { assigneeUserId: { in: ids } } } },
    ],
  };
}
