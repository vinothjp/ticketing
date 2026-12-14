import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Lookups the ticket and change-request imports share, each built once per
 * import (one query) and asked per row. A miss throws with the sheet's own
 * wording, which the importer turns into that row's error.
 */

/** A client named in a sheet by its Company code or its name (ignoring case). */
export async function clientMatcher(prisma: PrismaService, clientId: string) {
  const clients = await prisma.customerCompany.findMany({
    where: { clientId },
    select: { id: true, name: true, companyCode: true },
  });
  return (text: string, label = 'Client') => {
    const want = text.trim().toLowerCase();
    const byCode = clients.filter((c) => c.companyCode?.trim().toLowerCase() === want);
    if (byCode.length === 1) return byCode[0];
    const byName = clients.filter((c) => c.name.trim().toLowerCase() === want);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) throw new BadRequestException(`${label}: more than one client is named "${text}" — use its company code`);
    throw new BadRequestException(`${label}: no client has the company code or name "${text}"`);
  };
}

/** A value of a ticket option list (priority, category…), by its label or stored value → the stored value. */
export async function picklistMatcher(prisma: PrismaService, clientId: string, listKey: string) {
  const options = await prisma.picklistOption.findMany({
    where: { clientId, listKey, isActive: true },
    select: { value: true, label: true },
  });
  return (text: string, label: string) => {
    const want = text.trim().toLowerCase();
    const hit = options.find((o) => o.label.trim().toLowerCase() === want || o.value.trim().toLowerCase() === want);
    if (!hit) {
      throw new BadRequestException(`${label}: "${text}" is not one of ${options.map((o) => o.label).join(', ') || 'the list values'}`);
    }
    return hit.value;
  };
}
