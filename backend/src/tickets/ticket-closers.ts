// Who may finish a client's ticket (client request) — move its status to
// Resolved, Rejected, Duplicate or Closed. Set per client on the client screen
// (`CustomerCompany.ticketClosers`). Ticket status only: task statuses,
// technical-assistance tasks included, keep their own rules.
//
// Plain functions over Prisma, like `tech-assistance.ts`, so the DTO and the
// tickets service share one vocabulary without a module cycle.

import type { PrismaService } from '../prisma/prisma.service';
import { categoryTeam, isFunctionalOwner, techAssistanceEnabled, type TicketScope } from './tech-assistance';
import { technicalLeadFor } from './technical-lead';

export const TICKET_CLOSERS = ['FUNCTIONAL_LEAD', 'TECH_LEAD', 'ADMIN'] as const;
export type TicketCloser = (typeof TICKET_CLOSERS)[number];

const CLOSER_LABEL: Record<TicketCloser, string> = {
  FUNCTIONAL_LEAD: 'the functional lead',
  TECH_LEAD: 'the tech lead',
  ADMIN: 'an Admin',
};

/**
 * "Currently Not Feasible - Awaiting from SAP" (client request): final like Rejected —
 * nothing on the ticket changes again — and counted with the resolved / closed
 * tickets. Lower-cased, as `statusLabel()` returns it.
 */
export const AWAITING_SAP_LABEL = 'currently not feasible - awaiting from sap';

/** Status labels (lower-cased, as `statusLabel()` returns them) that finish a ticket. */
export const FINISHING_STATUS_LABELS = ['resolved', 'rejected', 'duplicate', 'closed', AWAITING_SAP_LABEL];

/** The client's configured closers; none for an internal ticket or an unconfigured client. */
async function closersFor(prisma: PrismaService, clientId: string, t: TicketScope): Promise<TicketCloser[]> {
  if (!t.customerCompanyId) return [];
  const company = await prisma.customerCompany.findFirst({
    where: { id: t.customerCompanyId, clientId },
    select: { ticketClosers: true },
  });
  return (company?.ticketClosers ?? []).filter((c): c is TicketCloser => (TICKET_CLOSERS as readonly string[]).includes(c));
}

/**
 * The ticket's tech lead(s) — its primary technical-assistance consultant. With
 * Technical Assistance Categories on, the lead (first consultant) of every
 * category the ticket has asked for; with it off, the Organization screen's
 * technical lead for the product line, whom an assistance task goes to.
 */
async function techLeads(prisma: PrismaService, clientId: string, t: TicketScope & { id: string }): Promise<string[]> {
  if (await techAssistanceEnabled(prisma, clientId)) {
    const entries = await prisma.ticketTechAssistance.findMany({ where: { ticketId: t.id }, select: { category: true } });
    const teams = await Promise.all(entries.map((e) => categoryTeam(prisma, clientId, t, e.category)));
    return teams.map((team) => team[0]).filter((id): id is string => !!id);
  }
  const { lead } = await technicalLeadFor(prisma, clientId, t);
  return lead ? [lead.id] : [];
}

/**
 * Whether `viewer` may finish this ticket. Unconfigured (or internal) → anyone
 * who may work it, as before. Otherwise any one of the ticked roles suffices.
 */
export async function mayFinishTicket(
  prisma: PrismaService,
  clientId: string,
  t: TicketScope & { id: string },
  viewer: { id: string; roles: string[] },
): Promise<{ allowed: boolean; closers: TicketCloser[] }> {
  const closers = await closersFor(prisma, clientId, t);
  if (!closers.length) return { allowed: true, closers };
  if (closers.includes('ADMIN') && viewer.roles.includes('Admin')) return { allowed: true, closers };
  // The functional lead's authority is also whoever holds the ticket now — a
  // reassignment hands it on without taking it from the head.
  if (closers.includes('FUNCTIONAL_LEAD') && (await isFunctionalOwner(prisma, clientId, t, viewer.id))) {
    return { allowed: true, closers };
  }
  if (closers.includes('TECH_LEAD') && (await techLeads(prisma, clientId, t)).includes(viewer.id)) {
    return { allowed: true, closers };
  }
  return { allowed: false, closers };
}

/**
 * The client ticks Tech lead and `viewerId` is this ticket's tech lead. Such a
 * lead may finish the ticket — resolve it (with its notes and time), reject,
 * duplicate or close it — though the rest of the ticket stays the functional
 * side's (client request: "that is why we have given that option").
 */
export async function isTickedTechLead(
  prisma: PrismaService,
  clientId: string,
  t: TicketScope & { id: string },
  viewerId: string,
): Promise<boolean> {
  const closers = await closersFor(prisma, clientId, t);
  return closers.includes('TECH_LEAD') && (await techLeads(prisma, clientId, t)).includes(viewerId);
}

/** "Only the functional lead or an Admin can resolve, reject or close this client's tickets". */
export function closersMessage(closers: TicketCloser[]): string {
  const names = closers.map((c) => CLOSER_LABEL[c]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0];
  return `Only ${list} can resolve, reject or close this client's tickets`;
}
