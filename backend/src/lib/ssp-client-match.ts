import type { PrismaService } from '../prisma/prisma.service';

/** `001`, `1` and `0001` are one company code; anything else is compared as text. */
const codeKey = (v: string | null | undefined) => {
  const t = (v ?? '').trim().toLowerCase();
  return /^\d+$/.test(t) ? String(Number(t)) : t;
};

/** A client name compared loosely — case, spacing, punctuation and "&"/"AND" ignored. */
export const nameKey = (v: string) => v.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

/**
 * Finds our client for a row of an SSP ticket report (the closed and pending
 * ticket imports). SSP puts its company code at the front of every ticket
 * number (`124-0002-2324`), but that code is trusted only when the names agree
 * too: in the trial data a run of clients carries codes one off SSP's, and a
 * code alone would put one client's tickets in front of another's company
 * admin. Otherwise the name decides — loosely, then exactly when two clients
 * differ only by punctuation ("L.L.C" / "LLC"). Built once per import.
 */
export async function sspClientMatcher(prisma: PrismaService, clientId: string) {
  const companies = await prisma.customerCompany.findMany({
    where: { clientId }, select: { id: true, name: true, companyCode: true },
  });
  const byCode = new Map<string, { id: string; name: string }>();
  for (const c of companies) if (c.companyCode) byCode.set(codeKey(c.companyCode), c);
  const byName = new Map<string, { id: string; name: string }[]>();
  for (const c of companies) {
    const k = nameKey(c.name);
    byName.set(k, [...(byName.get(k) ?? []), c]);
  }

  return (ticketNumber: string, customerName: string): { id: string; name: string } | { problem: string } => {
    const coded = byCode.get(codeKey(ticketNumber.split('-')[0]));
    if (coded && nameKey(coded.name) === nameKey(customerName)) return coded;
    const named = byName.get(nameKey(customerName)) ?? [];
    if (named.length === 1) return named[0];
    const exact = companies.filter((c) => c.name.trim().toLowerCase() === customerName.trim().toLowerCase());
    if (exact.length === 1) return exact[0];
    return {
      problem: coded
        ? `"${customerName}" is not a client here — the company code on its ticket number belongs to our client "${coded.name}". Fix the client's company code or name`
        : named.length > 1
          ? `more than one client is named "${customerName}"`
          : `"${customerName}" matches no client by company code or name`,
    };
  };
}
