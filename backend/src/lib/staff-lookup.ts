import type { PrismaService } from '../prisma/prisma.service';

/**
 * Matches a person named in an import sheet — by employee ID, full name,
 * username or email, ignoring case — to one active internal staff user of the tenant.
 * Built once per import (one query), then asked per row. Answers either the
 * user's id or why it could not be matched, so the importer can say so.
 */
export async function staffMatcher(prisma: PrismaService, clientId: string) {
  const staff = await prisma.user.findMany({
    where: { clientId, customerCompanyId: null },
    select: { id: true, employeeId: true, name: true, username: true, email: true, isActive: true },
  });
  const by = new Map<string, typeof staff>();
  for (const u of staff) {
    const keys = new Set([u.employeeId, u.name, u.username, u.email].map((k) => k?.trim().toLowerCase()).filter(Boolean) as string[]);
    for (const key of keys) by.set(key, [...(by.get(key) ?? []), u]);
  }
  return (text: string): { id?: string; problem?: string } => {
    const hits = by.get(text.trim().toLowerCase()) ?? [];
    const active = hits.filter((u) => u.isActive);
    if (active.length === 1) return { id: active[0].id };
    return {
      problem: !hits.length
        ? 'no staff user has that name, employee ID, username or email'
        : active.length > 1
          ? 'more than one staff user has that name; use their employee ID'
          : 'that user is inactive',
    };
  };
}
