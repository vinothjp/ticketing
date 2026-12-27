import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { AWAITING_SAP_LABEL } from '../tickets/ticket-closers';

/**
 * A client with work still in flight can be neither deleted nor deactivated
 * (client request). Two kinds of work count:
 *  - a ticket not yet finished — any status but Resolved, Closed, Rejected or
 *    Duplicate. A Resolved ticket only waiting for the client to acknowledge it
 *    does NOT block (client request), nor does one held for approval escape it;
 *  - a change request not closed yet — any stage short of Close, unless it was
 *    turned down (status Rejected / Cancelled, or rejected by the customer or
 *    the CAB), since such a CR never reaches Close.
 * Status is read off the tenant's own `ticketStatus` labels, like every other
 * ticket status check; the literals count too, since `reject()` writes
 * 'Rejected' directly. Plain function over Prisma, shared by delete, the status
 * switch and the Clients import's Status column.
 */
const FINISHED_LABELS = ['resolved', 'closed', 'rejected', 'duplicate', AWAITING_SAP_LABEL];
const TURNED_DOWN = ['rejected', 'cancelled'];

/** "TCK-000025, TCK-000031" — the first five, then how many more. */
const refList = (refs: string[]) =>
  refs.length > 5 ? `${refs.slice(0, 5).join(', ')} +${refs.length - 5} more` : refs.join(', ');

export async function assertNoOpenWork(
  prisma: PrismaService, clientId: string, companyId: string, action: 'delete' | 'deactivate',
) {
  const [tickets, options, crs, company] = await Promise.all([
    prisma.ticket.findMany({
      where: { clientId, customerCompanyId: companyId },
      select: { ticketStatus: true, ticketNumber: true },
    }),
    prisma.picklistOption.findMany({
      where: { clientId, listKey: 'ticketStatus' },
      select: { value: true, label: true },
    }),
    prisma.changeRequest.findMany({
      where: {
        clientId, customerCompanyId: companyId, stage: { not: 'Close' },
        approvalStatus: { not: 'REJECTED' }, cabApprovalStatus: { not: 'REJECTED' },
      },
      select: { crNumber: true, status: true },
    }),
    prisma.customerCompany.findFirst({ where: { id: companyId, clientId }, select: { name: true } }),
  ]);

  const finished = new Set(
    options.filter((o) => FINISHED_LABELS.includes((o.label ?? o.value).trim().toLowerCase())).map((o) => o.value),
  );
  const openTickets = tickets
    .filter((t) => !finished.has(t.ticketStatus) && !FINISHED_LABELS.includes(t.ticketStatus.trim().toLowerCase()))
    .map((t) => t.ticketNumber)
    .sort();
  const openCrs = crs
    .filter((c) => !TURNED_DOWN.includes(c.status.trim().toLowerCase()))
    .map((c) => c.crNumber)
    .sort();
  if (!openTickets.length && !openCrs.length) return;

  const parts: string[] = [];
  if (openTickets.length) {
    parts.push(`${openTickets.length} open ${openTickets.length === 1 ? 'ticket' : 'tickets'} (${refList(openTickets)})`);
  }
  if (openCrs.length) {
    parts.push(`${openCrs.length} ${openCrs.length === 1 ? 'change request' : 'change requests'} not closed yet (${refList(openCrs)})`);
  }
  throw new ConflictException(
    `${company?.name ?? 'This client'} can't be ${action === 'delete' ? 'deleted' : 'made inactive'} — it still has ${parts.join(' and ')}. Close them first.`,
  );
}

/**
 * An inactive client's people can't raise tickets or change requests (client
 * request); they can still sign in and read what they have. Staff-raised
 * tickets are not gated here — the staff New Ticket picker already hides an
 * inactive client.
 */
export async function assertClientActive(prisma: PrismaService, clientId: string, companyId: string | null | undefined) {
  if (!companyId) return;
  const company = await prisma.customerCompany.findFirst({ where: { id: companyId, clientId }, select: { status: true } });
  if (company && company.status !== 'ACTIVE') {
    throw new ForbiddenException('Your provider has made your account inactive, so new tickets and change requests can’t be raised. Please contact them.');
  }
}
