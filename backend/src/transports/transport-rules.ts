import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { isS4Hana } from '../customer-companies/deployment-model';
import { TR_DEAD, TR_RELEASED_OR_LATER, trLabel } from './transport-status';

/**
 * The TR rules the task services enforce (client request — the TR Review
 * screen). Plain functions over Prisma, so `TasksService` and `CrFlowService`
 * hold them without importing the transports module.
 */

export type TrTaskKind = 'TICKET_TASK' | 'CR_TASK';

const taskKey = (kind: TrTaskKind, taskId: string) =>
  kind === 'TICKET_TASK' ? { ticketTaskId: taskId } : { crTaskId: taskId };

/** A task's TRs that still count — every one not Cancelled or Rejected (a rejected TR is replaced by a new one). */
export function liveTransports(prisma: PrismaService, kind: TrTaskKind, taskId: string) {
  return prisma.transportRequest.findMany({
    where: { ...taskKey(kind, taskId), status: { notIn: TR_DEAD } },
    select: { trNumber: true, status: true },
    orderBy: { createdAt: 'asc' },
  });
}

async function productIsS4(prisma: PrismaService, productId: string | null | undefined) {
  if (!productId) return false;
  const p = await prisma.product.findUnique({ where: { id: productId }, select: { name: true } });
  return isS4Hana(p?.name);
}

/** Whether TRs apply to a ticket's tasks: its product is SAP S/4HANA (any deployment model). */
export async function ticketUsesTransports(prisma: PrismaService, ticketId: string) {
  const t = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { productId: true } });
  return productIsS4(prisma, t?.productId);
}

/** Whether TRs apply to a change request's tasks: its product is SAP S/4HANA. */
export async function crUsesTransports(prisma: PrismaService, changeRequestId: string) {
  const cr = await prisma.changeRequest.findUnique({ where: { id: changeRequestId }, select: { productId: true } });
  return productIsS4(prisma, cr?.productId);
}

/**
 * The "TR required" tick: only on an S/4HANA ticket or CR, and it can't be
 * taken off while the task still carries a TR that isn't Cancelled.
 */
export async function assertTrRequiredChange(
  prisma: PrismaService, kind: TrTaskKind,
  args: { parentId: string; taskId?: string; required: boolean },
) {
  if (args.required) {
    const applies = kind === 'TICKET_TASK'
      ? await ticketUsesTransports(prisma, args.parentId)
      : await crUsesTransports(prisma, args.parentId);
    if (!applies) throw new BadRequestException('TR required applies only to SAP S/4HANA products');
    return;
  }
  if (args.taskId && (await liveTransports(prisma, kind, args.taskId)).length) {
    throw new BadRequestException('This task has Transport Requests — cancel them before marking it TR not required');
  }
}

/** Deleting or cancelling a task that still has live TRs is refused. */
export async function assertNoLiveTransports(prisma: PrismaService, kind: TrTaskKind, taskId: string, action: string) {
  const live = await liveTransports(prisma, kind, taskId);
  if (live.length) {
    throw new BadRequestException(
      `Cancel this task's Transport Request${live.length === 1 ? '' : 's'} (${live.map((t) => t.trNumber).join(', ')}) on TR Review before ${action}`,
    );
  }
}

/**
 * A ticket task marked TR required (the caller checks the tick) completes only once it has a TR and every
 * TR not Cancelled is Imported to PRD — the change is live.
 */
export async function assertTicketTaskTransportsDone(prisma: PrismaService, taskId: string, title: string) {
  const live = await liveTransports(prisma, 'TICKET_TASK', taskId);
  if (!live.length) throw new BadRequestException(`"${title}" is marked TR required — add its Transport Request first`);
  const waiting = live.filter((t) => t.status !== 'PRD');
  if (waiting.length) {
    throw new BadRequestException(
      `"${title}" can be completed once its TRs are Imported to PRD — ${waiting.map((t) => `${t.trNumber} is ${trLabel(t.status)}`).join(', ')}`,
    );
  }
}

/**
 * A CR implementation task marked TR required (the caller checks the tick) completes once it has a TR and
 * every TR not Cancelled is Released (or further) — QA is UAT and PRD is the
 * Release stage, both after Implementation, so they gate the CR there instead.
 */
export async function assertCrTaskTransportsReleased(prisma: PrismaService, taskId: string, title: string) {
  const live = await liveTransports(prisma, 'CR_TASK', taskId);
  if (!live.length) throw new BadRequestException(`"${title}" is marked TR required — add its Transport Request first`);
  const waiting = live.filter((t) => !(TR_RELEASED_OR_LATER as string[]).includes(t.status));
  if (waiting.length) {
    throw new BadRequestException(
      `"${title}" can be completed once its TRs are Released — ${waiting.map((t) => `${t.trNumber} is ${trLabel(t.status)}`).join(', ')}`,
    );
  }
}

/**
 * A ticket marked TR required (client request — TRs raised on the ticket itself)
 * resolves only once it has a TR and every live one is Imported to PRD.
 */
export async function assertTicketTransportsDone(prisma: PrismaService, ticketId: string) {
  const t = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { trRequired: true } });
  if (!t?.trRequired) return;
  const live = await prisma.transportRequest.findMany({
    where: { ticketId, status: { notIn: TR_DEAD } }, select: { trNumber: true, status: true }, orderBy: { createdAt: 'asc' },
  });
  if (!live.length) throw new BadRequestException('This ticket is marked TR required — add its Transport Request first (Details tab)');
  const waiting = live.filter((x) => x.status !== 'PRD');
  if (waiting.length) {
    throw new BadRequestException(
      `The ticket can be resolved once its TRs are Imported to PRD — ${waiting.map((x) => `${x.trNumber} is ${trLabel(x.status)}`).join(', ')}`,
    );
  }
}

/** Leaving Release needs every live TR on the CR's tasks Imported to PRD. */
export async function assertCrTransportsInPrd(prisma: PrismaService, changeRequestId: string) {
  const waiting = await prisma.transportRequest.findMany({
    where: { crTask: { changeRequestId }, status: { notIn: [...TR_DEAD, 'PRD'] } },
    select: { trNumber: true, status: true },
  });
  if (waiting.length) {
    throw new BadRequestException(
      `Every Transport Request must be Imported to PRD to complete the Release — ${waiting.map((t) => `${t.trNumber} is ${trLabel(t.status)}`).join(', ')}`,
    );
  }
}
