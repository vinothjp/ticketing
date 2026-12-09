import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCrWithinContract } from '../change-requests/cr-limits';
import { logCrActivity } from '../change-requests/cr-activity';

/**
 * A ticket raised on a template of category "Change Request" is registered in
 * Change Management at once (client request): a
 * `ChangeRequest` row is written in the same transaction as the ticket, so
 * there is never one without the other. The Change Management module itself is
 * untouched — the CR is an ordinary record there, numbered from the same
 * `crSequence`, and the change team works it as any other.
 *
 * Plain functions over Prisma, like `cr-limits.ts`, so `TicketsModule` needs no
 * import of `ChangeRequestsModule`.
 */

interface ChangeTemplate {
  category: string | null;
  fields: { fieldKey: string; label: string | null; isCustom: boolean; options: unknown }[];
}

/** Whether tickets on this template are registered in Change Management. */
export const registersChange = (template: { category: string | null }) =>
  template.category?.trim().toLowerCase() === 'change request';

/**
 * The template's fields that mirror Change Management's New Change Request
 * form, and the CR column each fills. A dropdown names the CR option list its
 * answer is matched against (by label, then value); a text field is copied.
 */
const CR_FIELDS: { key: string; column: 'changeType' | 'changeGroup' | 'crType' | 'objective' | 'reasonForCr' | 'benefitToCustomer' | 'rollbackPlan'; list?: string }[] = [
  { key: 'cf_change_type', column: 'changeType', list: 'change_type' },
  { key: 'cf_change_group', column: 'changeGroup', list: 'change_group' },
  { key: 'cf_cr_type', column: 'crType', list: 'type' },
  { key: 'cf_objective', column: 'objective' },
  { key: 'cf_reason_for_the_change', column: 'reasonForCr' },
  { key: 'cf_benefit_to_the_customer', column: 'benefitToCustomer' },
  // Only on templates from before the rework — kept so they still carry over.
  { key: 'cf_rollback_plan', column: 'rollbackPlan' },
];

/**
 * The contract gate Change Management applies to a new customer CR — "CR
 * applicable" and "Max CRs per month" on the client's contract. Run before the
 * ticket is written, so a client whose contract does not cover CRs is refused
 * the ticket rather than left with one that has no CR behind it.
 */
export function assertChangeAllowed(prisma: PrismaService, clientId: string, customerCompanyId: string | null, productId?: string | null) {
  return assertCrWithinContract(prisma, clientId, null, {
    changeSource: customerCompanyId ? 'CUSTOMER' : 'INTERNAL',
    customerCompanyId,
    productId: customerCompanyId ? productId ?? null : null,
    status: 'New',
    approvalStatus: 'NONE',
    cabApprovalStatus: 'NONE',
  }, { createdAt: new Date() });
}

const text = (v: unknown) => (v == null ? '' : String(v).trim());

/** A custom field's stored value as the person picked it — its option label. */
function shown(value: unknown, options: unknown): string {
  const opts = Array.isArray(options) ? (options as { value?: unknown; label?: unknown }[]) : [];
  const one = (v: unknown) => text(opts.find((o) => text(o.value) === text(v))?.label ?? v);
  return Array.isArray(value) ? value.map(one).filter(Boolean).join(', ') : one(value);
}

/**
 * Everything the new CR carries, read off the ticket being created. Lookups
 * (names, the priority match) happen here, before the transaction opens.
 */
export async function changeRequestDraft(
  prisma: PrismaService,
  clientId: string,
  template: ChangeTemplate,
  t: {
    subject: string; description: string; customerCompanyId: string | null; productId?: string | null; moduleId: string | null;
    priority: string | null; requestorName: string | null; customFields: Record<string, unknown>;
  },
  actor: { id: string; name: string | null },
) {
  const [company, product, module, ticketPriority] = await Promise.all([
    t.customerCompanyId
      ? prisma.customerCompany.findFirst({ where: { id: t.customerCompanyId, clientId }, select: { name: true } })
      : null,
    t.productId ? prisma.product.findFirst({ where: { id: t.productId, clientId }, select: { name: true } }) : null,
    t.moduleId ? prisma.productModule.findUnique({ where: { id: t.moduleId }, select: { name: true } }) : null,
    t.priority
      ? prisma.picklistOption.findFirst({ where: { clientId, listKey: 'priority', value: t.priority }, select: { label: true } })
      : null,
  ]);
  // The two priority lists are separate stores; match the CR one by label.
  const priorityLabel = ticketPriority?.label ?? t.priority;
  const crPriority = priorityLabel
    ? await prisma.changeRequestOption.findFirst({
        where: { clientId, listKey: 'priority', isActive: true, label: { equals: priorityLabel, mode: 'insensitive' } },
        select: { value: true },
      })
    : null;

  // Each mirrored field fills its CR column. A dropdown answer the CR list
  // doesn't hold is left out of that column and kept in Comments instead.
  const columns: Partial<Record<(typeof CR_FIELDS)[number]['column'], string>> = {};
  const mapped = new Set<string>();
  for (const f of CR_FIELDS) {
    const field = template.fields.find((x) => x.fieldKey === f.key);
    const answer = field ? shown(t.customFields[f.key], field.options) : '';
    if (!answer) continue;
    if (f.list) {
      const raw = text(t.customFields[f.key]);
      const opt = await prisma.changeRequestOption.findFirst({
        where: {
          clientId, listKey: f.list, isActive: true,
          OR: [{ label: { equals: answer, mode: 'insensitive' } }, { value: { equals: raw, mode: 'insensitive' } }],
        },
        select: { value: true },
      });
      if (!opt) continue;
      columns[f.column] = opt.value;
    } else {
      columns[f.column] = answer;
    }
    mapped.add(f.key);
  }

  // Any other answer on the template's own fields is kept, labelled, in the
  // CR's Comments so nothing typed is lost.
  const answers = template.fields
    .filter((f) => f.isCustom && !mapped.has(f.fieldKey))
    .map((f) => ({ label: f.label?.trim() || f.fieldKey, value: shown(t.customFields[f.fieldKey], f.options) }))
    .filter((a) => a.value)
    .map((a) => `${a.label}: ${a.value}`);

  return (ticketNumber: string): Omit<Prisma.ChangeRequestUncheckedCreateInput, 'crNumber'> => ({
    clientId,
    title: t.subject.trim() || ticketNumber,
    description: t.description.trim() || null,
    changeSource: t.customerCompanyId ? 'CUSTOMER' : 'INTERNAL',
    customerCompanyId: t.customerCompanyId,
    customer: company?.name ?? null,
    // The ticket's product rides along, so the CR counts against it (client request).
    productId: product ? t.productId : null,
    productName: product?.name ?? null,
    // A CR records no module (client request).
    moduleId: null,
    moduleName: null,
    priority: crPriority?.value ?? null,
    ...columns,
    requestedBy: t.requestorName?.trim() || null,
    comments: [`Raised from ticket ${ticketNumber}.`, ...answers].join('\n'),
    crDate: new Date(),
    createdBy: actor.id,
    createdByName: actor.name,
    updatedBy: actor.id,
  });
}

/**
 * A Change Request ticket turned down — by the customer's company admin or the
 * provider's Admin — turns its CR down too (client request). CRs are never
 * deleted, so it is set to the "Rejected" status (which also stops it counting
 * against the client's monthly CR limit) and the reason goes in its history.
 */
export async function rejectLinkedChangeRequest(
  prisma: PrismaService,
  clientId: string,
  ticket: { id: string; ticketNumber: string },
  actorId: string,
  reason: string,
) {
  const cr = await prisma.changeRequest.findFirst({ where: { ticketId: ticket.id, clientId }, select: { id: true } });
  if (!cr) return;
  const rejected = await prisma.changeRequestOption.findFirst({
    where: { clientId, listKey: 'status', label: { equals: 'Rejected', mode: 'insensitive' } },
    select: { value: true },
  });
  await prisma.changeRequest.update({ where: { id: cr.id }, data: { status: rejected?.value ?? 'Rejected', updatedBy: actorId } });
  await logCrActivity(prisma, {
    clientId, changeRequestId: cr.id, actorUserId: actorId, type: 'TICKET_REJECTED',
    summary: `Rejected on ticket ${ticket.ticketNumber}: ${reason}`,
  });
}
