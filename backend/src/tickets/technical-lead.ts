import type { PrismaService } from '../prisma/prisma.service';
import { isS4Hana } from '../customer-companies/deployment-model';

/**
 * Who a ticket task raised for technical assistance goes to by default (client
 * request): the Organization screen's technical lead for the ticket's product
 * line. Plain functions over Prisma, so the task flow and the Email
 * Configuration's TECHNICAL_LEAD recipient share one rule.
 *
 *   SAP Business One                  → technicalLeadB1Id
 *   S/4HANA, client's Private Cloud   → technicalLeadS4PrivateId
 *   S/4HANA, client's Public Cloud    → technicalLeadS4PublicId
 *   S/4HANA, client's On-Premises     → technicalLeadS4OnPremId
 *
 * Anything else has no technical lead. `reason` says why, in words the Add
 * task tick shows on hover.
 */
export type TechnicalLine = 'B1' | 'S4_PRIVATE' | 'S4_PUBLIC' | 'S4_ON_PREM';

export interface TechnicalLeadResult {
  line: TechnicalLine | null;
  lead: { id: string; username: string; name: string | null; email: string | null } | null;
  reason: string | null;
}

/** SAP Business One, by name or code ("SAP Business One", "SAP B1", code "B1"). */
export const isBusinessOne = (name?: string | null, code?: string | null) =>
  [name, code].some((v) => !!v && /business\s*one|\bb\s*1\b/i.test(v));

const LEAD_COLUMN: Record<TechnicalLine, 'technicalLeadB1Id' | 'technicalLeadS4PrivateId' | 'technicalLeadS4PublicId' | 'technicalLeadS4OnPremId'> = {
  B1: 'technicalLeadB1Id',
  S4_PRIVATE: 'technicalLeadS4PrivateId',
  S4_PUBLIC: 'technicalLeadS4PublicId',
  S4_ON_PREM: 'technicalLeadS4OnPremId',
};
const S4_LINE: Record<string, TechnicalLine> = {
  PRIVATE_CLOUD: 'S4_PRIVATE',
  PUBLIC_CLOUD: 'S4_PUBLIC',
  ON_PREMISES: 'S4_ON_PREM',
  // ECC has no technical lead of its own on the Organization screen; with
  // Technical Assistance on (always, per the client) the categories' leads apply.
};
const ASSIGN_FIRST = 'Assign a technical lead first';

export async function technicalLeadFor(
  prisma: PrismaService,
  clientId: string,
  ticket: { productId: string | null; customerCompanyId: string | null },
): Promise<TechnicalLeadResult> {
  const none = (reason: string, line: TechnicalLine | null = null): TechnicalLeadResult => ({ line, lead: null, reason });
  if (!ticket.productId) return none('Pick the ticket’s product first');
  const product = await prisma.product.findFirst({ where: { id: ticket.productId, clientId }, select: { name: true, code: true } });
  if (!product) return none(ASSIGN_FIRST);

  let line: TechnicalLine | null = null;
  if (isS4Hana(product.name)) {
    const cp = ticket.customerCompanyId
      ? await prisma.customerCompanyProduct.findFirst({
          where: { customerCompanyId: ticket.customerCompanyId, productId: ticket.productId, customerCompany: { clientId } },
          select: { deploymentModel: true },
        })
      : null;
    line = cp?.deploymentModel ? S4_LINE[cp.deploymentModel] ?? null : null;
    if (!line) {
      return none(ticket.customerCompanyId
        ? 'Set this client’s deployment model first'
        : 'An internal S/4HANA ticket has no deployment model, so no technical lead applies');
    }
  } else if (isBusinessOne(product.name, product.code)) {
    line = 'B1';
  } else {
    return none(`No technical lead is set up for ${product.name}`);
  }

  const org = await prisma.client.findUnique({ where: { id: clientId }, select: { [LEAD_COLUMN[line]]: true } });
  const leadId = (org as Record<string, string | null> | null)?.[LEAD_COLUMN[line]] ?? null;
  if (!leadId) return none(ASSIGN_FIRST, line);
  const lead = await prisma.user.findFirst({
    where: { id: leadId, clientId, isActive: true, customerCompanyId: null },
    select: { id: true, username: true, name: true, email: true },
  });
  return lead ? { line, lead, reason: null } : none(ASSIGN_FIRST, line);
}
