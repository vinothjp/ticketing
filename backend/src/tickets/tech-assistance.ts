// Technical Assistance Categories (client request): who the functional and the
// technical people of a ticket are. Plain functions over Prisma, so tickets,
// tasks and the tech-assistance module share one rule without a module cycle.
//
// Everything here applies only while the organization's switch
// (`Client.techAssistanceEnabled`) is on.

import type { PrismaService } from '../prisma/prisma.service';

export const TECH_CATEGORY_LIST = 'technicalAssistanceCategory';
export const TECH_OPEN = 'OPEN';
export const TECH_COMPLETED = 'COMPLETED';

export interface TicketScope {
  customerCompanyId: string | null;
  productId: string | null;
  moduleId: string | null;
}

export async function techAssistanceEnabled(prisma: PrismaService, clientId: string): Promise<boolean> {
  const org = await prisma.client.findUnique({ where: { id: clientId }, select: { techAssistanceEnabled: true } });
  return !!org?.techAssistanceEnabled;
}

/** The tenant's categories, value → label, active ones only unless asked. */
export async function categoryLabels(
  prisma: PrismaService, clientId: string, includeInactive = false,
): Promise<Map<string, string>> {
  const rows = await prisma.picklistOption.findMany({
    where: { clientId, listKey: TECH_CATEGORY_LIST, ...(includeInactive ? {} : { isActive: true }) },
    orderBy: { sortOrder: 'asc' },
    select: { value: true, label: true },
  });
  return new Map(rows.map((r) => [r.value, r.label || r.value]));
}

/**
 * The categories a ticket may ask for: the product's (Products screen), and —
 * for a client's ticket — only those also ticked for that client on its client
 * product screen. An internal ticket has no client, so the product's alone.
 */
export async function applicableCategories(
  prisma: PrismaService, clientId: string, t: TicketScope,
): Promise<string[]> {
  if (!t.productId) return [];
  const product = await prisma.product.findFirst({ where: { id: t.productId, clientId }, select: { techCategories: true } });
  if (!product) return [];
  if (!t.customerCompanyId) return product.techCategories;
  const cp = await prisma.customerCompanyProduct.findFirst({
    where: { customerCompanyId: t.customerCompanyId, productId: t.productId },
    select: { techCategories: true },
  });
  const ticked = new Set(cp?.techCategories ?? []);
  return product.techCategories.filter((c) => ticked.has(c));
}

/** Ids → the active internal staff among them, keeping the given order. */
export async function activeStaff(prisma: PrismaService, clientId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const users = await prisma.user.findMany({
    where: { id: { in: unique }, clientId, isActive: true, customerCompanyId: null },
    select: { id: true },
  });
  const ok = new Set(users.map((u) => u.id));
  return unique.filter((id) => ok.has(id));
}

/**
 * The functional consultants of a ticket's product, in priority order: the
 * client's rows for this product (the module's when the product is assigned per
 * module, else the whole-product ones), then the client's default consultants,
 * then the Products screen's list. Within each, the primary leads. The first
 * one is the head, who owns the ticket.
 */
export async function functionalTeam(
  prisma: PrismaService, clientId: string, t: TicketScope,
  opts: { catalogue?: boolean } = {},
): Promise<string[]> {
  if (!t.productId) return [];
  const product = await prisma.product.findFirst({
    where: { id: t.productId, clientId },
    select: { consultantMode: true },
  });
  if (!product) return [];
  const byModule = product.consultantMode === 'MODULES';
  const moduleId = byModule ? t.moduleId : null;

  const ids: string[] = [];
  if (t.customerCompanyId) {
    const rows = await prisma.customerConsultant.findMany({
      where: { clientId, customerCompanyId: t.customerCompanyId, track: 'FUNCTIONAL' },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      select: { userId: true, productId: true, moduleId: true },
    });
    // A per-module product with no module on the ticket has no module rows to read.
    if (!byModule || moduleId) {
      ids.push(...rows.filter((r) => r.productId === t.productId && r.moduleId === moduleId).map((r) => r.userId));
    }
    ids.push(...rows.filter((r) => !r.productId && !r.moduleId).map((r) => r.userId));
  }
  // `catalogue: false` stops at the client's own people (the head's reassign list).
  const catalogue = opts.catalogue === false
    ? []
    : byModule
    ? moduleId
      ? await prisma.moduleConsultant.findMany({
          where: { moduleId, track: 'FUNCTIONAL', module: { productId: t.productId } },
          orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
          select: { userId: true },
        })
      : []
    : await prisma.productConsultant.findMany({
        where: { productId: t.productId, track: 'FUNCTIONAL' },
        orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
        select: { userId: true },
      });
  ids.push(...catalogue.map((r) => r.userId));
  return activeStaff(prisma, clientId, ids);
}

/**
 * Who the ticket's functional head may hand it to directly (client request):
 * the client's Functional consultants on this module (the whole-product row for
 * a product assigned as a whole), then the client's default Functional
 * consultants — the head among them. An internal ticket has no client page, so
 * it reads the Products screen's row.
 */
export async function headReassignTeam(
  prisma: PrismaService, clientId: string, t: TicketScope,
): Promise<string[]> {
  return functionalTeam(prisma, clientId, t, { catalogue: !t.customerCompanyId });
}

/**
 * The functional head of a ticket — who owns it (client request): the primary
 * Functional consultant on the client's own product page, on the ticket's
 * module row (the whole-product row when the product is assigned as a whole).
 * Deliberately no fallback to the client's default consultants or the Products
 * screen: with nobody there the ticket is left unassigned for the project
 * manager. An internal ticket has no client page, so it reads the Products
 * screen's row the same way. Inactive people are skipped.
 */
export async function functionalHead(
  prisma: PrismaService, clientId: string, t: TicketScope,
): Promise<string | null> {
  if (!t.productId) return null;
  const product = await prisma.product.findFirst({
    where: { id: t.productId, clientId },
    select: { consultantMode: true },
  });
  if (!product) return null;
  const moduleId = product.consultantMode === 'MODULES' ? t.moduleId : null;
  if (product.consultantMode === 'MODULES' && !moduleId) return null;
  const rows = t.customerCompanyId
    ? await prisma.customerConsultant.findMany({
        where: { clientId, customerCompanyId: t.customerCompanyId, productId: t.productId, moduleId, track: 'FUNCTIONAL' },
        orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
        select: { userId: true },
      })
    : moduleId
      ? await prisma.moduleConsultant.findMany({
          where: { moduleId, track: 'FUNCTIONAL', module: { productId: t.productId } },
          orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
          select: { userId: true },
        })
      : await prisma.productConsultant.findMany({
          where: { productId: t.productId, track: 'FUNCTIONAL' },
          orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
          select: { userId: true },
        });
  const [head] = await activeStaff(prisma, clientId, rows.map((r) => r.userId));
  return head ?? null;
}

/**
 * Every functional consultant of the product, whatever the module — who a
 * functional *task* may be given to ("himself or another functional
 * consultant"). The ticket itself stays with its module's head.
 */
export async function functionalPool(
  prisma: PrismaService, clientId: string, t: TicketScope,
): Promise<string[]> {
  if (!t.productId) return [];
  const [clientRows, productRows, moduleRows, own] = await Promise.all([
    t.customerCompanyId
      ? prisma.customerConsultant.findMany({
          where: {
            clientId, customerCompanyId: t.customerCompanyId, track: 'FUNCTIONAL',
            OR: [{ productId: t.productId }, { productId: null }],
          },
          select: { userId: true },
        })
      : Promise.resolve([] as { userId: string }[]),
    prisma.productConsultant.findMany({ where: { productId: t.productId, track: 'FUNCTIONAL' }, select: { userId: true } }),
    prisma.moduleConsultant.findMany({ where: { track: 'FUNCTIONAL', module: { productId: t.productId } }, select: { userId: true } }),
    functionalTeam(prisma, clientId, t),
  ]);
  return activeStaff(prisma, clientId, [...own, ...[...clientRows, ...productRows, ...moduleRows].map((r) => r.userId)]);
}

/**
 * Who the Resource planner offers a ticket's tasks to (client request): the
 * client's own consultants on the ticket's product (every module and track)
 * and the client's default consultants — nobody else. Null = no
 * limit (a ticket with no product). An internal ticket has no client lists, so
 * it offers the product's functional pool.
 */
export async function plannerPool(
  prisma: PrismaService, clientId: string, t: TicketScope & { id: string },
): Promise<string[] | null> {
  if (!t.productId) return null;
  if (!t.customerCompanyId) {
    const pool = await functionalPool(prisma, clientId, t);
    return pool.length ? pool : null;
  }
  const rows = await prisma.customerConsultant.findMany({
    where: {
      clientId, customerCompanyId: t.customerCompanyId,
      OR: [{ productId: t.productId }, { productId: null, moduleId: null }],
    },
    select: { userId: true },
    orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
  });
  return activeStaff(prisma, clientId, rows.map((r) => r.userId));
}

/**
 * The Resource planner opened from the Tickets list (client request), with a
 * customer picked: that customer's own consultants — on the picked module's
 * product (its rows and the whole-product rows) when a module is picked, on
 * every product otherwise — and its default consultants.
 */
export async function customerPlannerPool(
  prisma: PrismaService, clientId: string, customerCompanyId: string, moduleId?: string | null,
): Promise<string[]> {
  const mod = moduleId ? await prisma.productModule.findUnique({ where: { id: moduleId }, select: { productId: true } }) : null;
  const rows = await prisma.customerConsultant.findMany({
    where: {
      clientId, customerCompanyId,
      ...(mod && {
        OR: [
          { productId: mod.productId, moduleId },
          { productId: mod.productId, moduleId: null },
          { productId: null, moduleId: null },
        ],
      }),
    },
    select: { userId: true },
    orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
  });
  return activeStaff(prisma, clientId, rows.map((r) => r.userId));
}

/**
 * The technical consultants of one category for a ticket: the client product's
 * own list, then the product's. The first is the head of that category.
 */
export async function categoryTeam(
  prisma: PrismaService, clientId: string, t: TicketScope, category: string,
): Promise<string[]> {
  if (!t.productId) return [];
  const [own, base] = await Promise.all([
    t.customerCompanyId
      ? prisma.customerTechConsultant.findMany({
          where: { clientId, customerCompanyId: t.customerCompanyId, productId: t.productId, category },
          orderBy: { sortOrder: 'asc' },
          select: { userId: true },
        })
      : Promise.resolve([] as { userId: string }[]),
    prisma.productTechConsultant.findMany({
      where: { productId: t.productId, category, product: { clientId } },
      orderBy: { sortOrder: 'asc' },
      select: { userId: true },
    }),
  ]);
  return activeStaff(prisma, clientId, [...own, ...base].map((r) => r.userId));
}

/**
 * Who a task under a category may be given to: that category's consultants plus
 * the product's technical-track consultants (the client's and the Products
 * screen's) — "the technical team member who is going to work on it".
 */
export async function technicalTaskTeam(
  prisma: PrismaService, clientId: string, t: TicketScope, category: string,
): Promise<string[]> {
  if (!t.productId) return [];
  const [team, clientRows, productRows, moduleRows] = await Promise.all([
    categoryTeam(prisma, clientId, t, category),
    t.customerCompanyId
      ? prisma.customerConsultant.findMany({
          where: {
            clientId, customerCompanyId: t.customerCompanyId, track: 'TECHNICAL',
            OR: [{ productId: t.productId }, { productId: null }],
          },
          select: { userId: true },
        })
      : Promise.resolve([] as { userId: string }[]),
    prisma.productConsultant.findMany({ where: { productId: t.productId, track: 'TECHNICAL' }, select: { userId: true } }),
    prisma.moduleConsultant.findMany({ where: { track: 'TECHNICAL', module: { productId: t.productId } }, select: { userId: true } }),
  ]);
  return activeStaff(prisma, clientId, [...team, ...[...clientRows, ...productRows, ...moduleRows].map((r) => r.userId)]);
}

export interface TechRosterRow {
  userId: string;
  /** "Basis · lead", "Basis consultant", "Technical consultant", "Default consultant". */
  label: string;
  lead: boolean;
  /** The categories (option values) this person leads or consults in. */
  categories: string[];
}

/**
 * The Resource planner's "Assign to technical team" rows (client request), in
 * this order, each person once at their first place: every category's lead,
 * then each category's consultants, then the product's Technical-track
 * consultants (the client's own, then the Products screen's), then the client's
 * Technical default consultants. One category, or every category the scopes
 * allow (`applicableCategories`) — several scopes (a customer's products) are
 * merged group by group.
 */
export async function techRoster(
  prisma: PrismaService, clientId: string, scopes: TicketScope[], category?: string | null,
): Promise<TechRosterRow[]> {
  const labels = await categoryLabels(prisma, clientId, true);
  const leads: { id: string; cat: string }[] = [];
  const members: { id: string; cat: string }[] = [];
  const technical: string[] = [];
  const defaults: string[] = [];
  const order = [...labels.keys()];
  for (const s of scopes.filter((x) => x.productId)) {
    const cats = (await applicableCategories(prisma, clientId, s))
      .filter((c) => !category || c === category)
      .sort((a, b) => order.indexOf(a) - order.indexOf(b));
    for (const c of cats) {
      const [lead, ...rest] = await categoryTeam(prisma, clientId, s, c);
      if (lead) leads.push({ id: lead, cat: c });
      for (const id of rest) members.push({ id, cat: c });
    }
    const [own, base, mods, defs] = await Promise.all([
      s.customerCompanyId
        ? prisma.customerConsultant.findMany({
            where: { clientId, customerCompanyId: s.customerCompanyId, productId: s.productId, track: 'TECHNICAL' },
            orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }], select: { userId: true },
          })
        : Promise.resolve([] as { userId: string }[]),
      prisma.productConsultant.findMany({
        where: { productId: s.productId!, track: 'TECHNICAL' }, orderBy: { sortOrder: 'asc' }, select: { userId: true },
      }),
      prisma.moduleConsultant.findMany({
        where: { track: 'TECHNICAL', module: { productId: s.productId! } }, orderBy: { sortOrder: 'asc' }, select: { userId: true },
      }),
      s.customerCompanyId
        ? prisma.customerConsultant.findMany({
            where: { clientId, customerCompanyId: s.customerCompanyId, productId: null, moduleId: null, track: 'TECHNICAL' },
            orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }], select: { userId: true },
          })
        : Promise.resolve([] as { userId: string }[]),
    ]);
    technical.push(...[...own, ...base, ...mods].map((r) => r.userId));
    defaults.push(...defs.map((r) => r.userId));
  }
  // Category leads come grouped by category too, so sort both by the list's order.
  const byCat = (a: { cat: string }, b: { cat: string }) => order.indexOf(a.cat) - order.indexOf(b.cat);
  leads.sort(byCat);
  members.sort(byCat);
  const active = new Set(await activeStaff(prisma, clientId, [
    ...leads.map((x) => x.id), ...members.map((x) => x.id), ...technical, ...defaults,
  ]));
  const rows = new Map<string, TechRosterRow>();
  const catsOf = new Map<string, Set<string>>();
  for (const x of [...leads, ...members]) {
    if (!catsOf.has(x.id)) catsOf.set(x.id, new Set());
    catsOf.get(x.id)!.add(x.cat);
  }
  const add = (id: string, label: string, lead: boolean) => {
    if (!active.has(id) || rows.has(id)) return;
    rows.set(id, { userId: id, label, lead, categories: [...(catsOf.get(id) ?? [])] });
  };
  const name = (c: string) => labels.get(c) ?? c;
  for (const x of leads) add(x.id, `${name(x.cat)} · lead`, true);
  for (const x of members) add(x.id, `${name(x.cat)} consultant`, false);
  for (const id of technical) add(id, 'Technical consultant', false);
  for (const id of defaults) add(id, 'Default consultant', false);
  return [...rows.values()];
}

/**
 * The ticket's functional authority (client request): whoever holds the ticket
 * now **and** its functional head. A reassignment hands the work on without
 * taking the head's rights away — Anita reassigns to Suresh, and both may raise
 * tasks, judge the functional ones and use the Technical assistance box.
 */
export async function isFunctionalOwner(
  prisma: PrismaService, clientId: string, t: TicketScope & { id: string }, userId: string,
): Promise<boolean> {
  const holds = await prisma.ticketTechnician.findFirst({ where: { ticketId: t.id, userId }, select: { id: true } });
  if (holds) return true;
  return (await functionalHead(prisma, clientId, t)) === userId;
}

/** Whether `userId` leads any technical assistance category on this ticket. */
export async function leadsTicketCategory(prisma: PrismaService, ticketId: string, userId: string): Promise<boolean> {
  return !!(await prisma.ticketTechAssistance.findFirst({ where: { ticketId, consultantUserId: userId }, select: { id: true } }));
}

/**
 * Where `userId` is the functional head, as ticket filters — so the head keeps
 * seeing a ticket after handing it to someone else (client request). One entry
 * per client product / module row (or Products-screen row, for internal
 * tickets) whose head they are, checked with `functionalHead` itself so the
 * list and the single-ticket read agree.
 */
export async function headedScopes(
  prisma: PrismaService, clientId: string, userId: string,
): Promise<{ customerCompanyId: string | null; productId: string; moduleId?: string }[]> {
  const [clientRows, moduleRows, productRows] = await Promise.all([
    prisma.customerConsultant.findMany({
      where: { clientId, userId, track: 'FUNCTIONAL', productId: { not: null } },
      select: { customerCompanyId: true, productId: true, moduleId: true },
    }),
    prisma.moduleConsultant.findMany({
      where: { userId, track: 'FUNCTIONAL', module: { product: { clientId, consultantMode: 'MODULES' } } },
      select: { moduleId: true, module: { select: { productId: true } } },
    }),
    prisma.productConsultant.findMany({
      where: { userId, track: 'FUNCTIONAL', product: { clientId, consultantMode: 'PRODUCT' } },
      select: { productId: true },
    }),
  ]);
  const candidates = new Map<string, { customerCompanyId: string | null; productId: string; moduleId: string | null }>();
  const add = (customerCompanyId: string | null, productId: string, moduleId: string | null) =>
    candidates.set(`${customerCompanyId}|${productId}|${moduleId}`, { customerCompanyId, productId, moduleId });
  const modes = new Map(
    (await prisma.product.findMany({
      where: { clientId, id: { in: [...new Set(clientRows.map((r) => r.productId!))] } },
      select: { id: true, consultantMode: true },
    })).map((p) => [p.id, p.consultantMode]),
  );
  for (const r of clientRows) {
    if (!r.productId || !modes.has(r.productId)) continue;
    const byModule = modes.get(r.productId) === 'MODULES';
    // Only the row shape the product's mode reads counts.
    if (byModule ? r.moduleId : !r.moduleId) add(r.customerCompanyId, r.productId, r.moduleId);
  }
  for (const r of moduleRows) add(null, r.module.productId, r.moduleId);
  for (const r of productRows) add(null, r.productId, null);
  const heads = await Promise.all(
    [...candidates.values()].map(async (c) => ((await functionalHead(prisma, clientId, c)) === userId ? c : null)),
  );
  return heads
    .filter((c): c is NonNullable<typeof c> => !!c)
    .map((c) => ({ customerCompanyId: c.customerCompanyId, productId: c.productId, ...(c.moduleId ? { moduleId: c.moduleId } : {}) }));
}
