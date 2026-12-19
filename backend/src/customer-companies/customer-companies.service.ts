import { EmailTemplatesService } from '../email-templates/email-templates.service';
import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { MailerService } from '../mail/mailer.service';
import * as bcrypt from 'bcryptjs';
import { randomInt } from 'crypto';

/**
 * A temporary password for a login the import creates: 10 characters with a
 * capital, a small letter, a digit and a symbol, none easily misread (no O/0,
 * l/1/I) — it is typed from an email.
 */
function temporaryPassword(): string {
  const sets = ['ABCDEFGHJKMNPQRSTUVWXYZ', 'abcdefghjkmnpqrstuvwxyz', '23456789', '@#$%'];
  const all = sets.join('');
  const chars = [...sets.map((set) => set[randomInt(set.length)]), ...Array.from({ length: 6 }, () => all[randomInt(all.length)])];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
import { unlink } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { assertUserDeletable } from '../users/user-links';
import { CLIENT_TYPES, CLIENT_TYPE_LABELS, type ClientType } from './client-type';
import { CreateCompanyDto, UpdateCompanyDto, CreateContactDto, CustomerAdminDto } from './dto/customer-company.dto';
import { CUSTOMER_ADMIN_ROLE, assertNoCustomerAdmin, currentCustomerAdmin } from './customer-admin';
import { offModules, productOffForClient } from './module-switch';
import { assertNoOpenWork } from './client-open-work';
import { TECH_CATEGORY_LIST } from '../tickets/tech-assistance';
import { assertAssignableManager, managerName, MANAGER_SELECT } from './client-managers';
import {
  CLIENT_COLUMNS, CLIENT_IMPORT_NOTES, CLIENT_STATUSES, CLIENT_STATUS_LABELS,
  CONTRACT_COLUMNS, CONSULTANT_COLUMNS, DEFAULT_CONSULTANTS_PRODUCT, techAssistanceColumns, type ContractSheetRow, type ConsultantSheetRow,
} from './client-sheet';
import {
  exportWorkbook, importTemplate, readSheet, rowReader, asText, asEnum, errorText,
  tenantDateFormat,
} from '../lib/spreadsheet';
import type { ImportResult } from '../lib/spreadsheet';

/** Trimmed, blank-free, de-duplicated copy of a string list (order kept). */

export const CUSTOMER_ROLE = 'Customer';
export { CUSTOMER_ADMIN_ROLE };

@Injectable()
export class CustomerCompaniesService {
  private readonly logger = new Logger(CustomerCompaniesService.name);

  constructor(
    private prisma: PrismaService,
    private mailer: MailerService,
    private emailTemplates: EmailTemplatesService,
  ) {}

  /** Find-or-create the tenant's "Customer" role (contact users are assigned to it). */
  private async customerRoleId(clientId: string) {
    const existing = await this.prisma.role.findFirst({ where: { clientId, name: CUSTOMER_ROLE } });
    if (existing) return existing.id;
    const created = await this.prisma.role.create({
      data: { name: CUSTOMER_ROLE, description: 'External customer contact', clientId },
    });
    return created.id;
  }

  /** Find-or-create the tenant's "CustomerAdmin" role (a customer company's own admin). */
  private async customerAdminRoleId(clientId: string) {
    const existing = await this.prisma.role.findFirst({ where: { clientId, name: CUSTOMER_ADMIN_ROLE } });
    if (existing) return existing.id;
    const created = await this.prisma.role.create({
      data: { name: CUSTOMER_ADMIN_ROLE, description: 'Customer company administrator', clientId },
    });
    return created.id;
  }

  /**
   * The ITSM dashboards' "AMC contracts near expiry": coverage still running that
   * ends within `days`, soonest first. Reads the same two shapes the expiry sweep
   * does — a PRODUCT-scope client's per-product `amcEnd`, a CUSTOMER-scope
   * client's shared `contractEnd` — so the list matches the reminders that go
   * out. Dates only, never what the client pays, so staff may read it.
   */
  async amcExpiring(clientId: string, days = 90) {
    const now = new Date();
    const until = new Date(now.getTime() + days * 86_400_000);
    const [products, contracts] = await Promise.all([
      this.prisma.customerCompanyProduct.findMany({
        where: {
          status: 'ACTIVE',
          amcEnd: { gt: now, lte: until },
          customerCompany: { clientId, contractScope: 'PRODUCT', clientType: 'AMC' },
        },
        select: {
          id: true, amcEnd: true,
          product: { select: { name: true } },
          customerCompany: { select: { id: true, name: true, code: true } },
        },
      }),
      this.prisma.customerCompany.findMany({
        where: { clientId, contractScope: 'CUSTOMER', clientType: 'AMC', contractEnd: { gt: now, lte: until } },
        select: { id: true, name: true, code: true, contractEnd: true },
      }),
    ]);
    const daysLeft = (d: Date) => Math.ceil((d.getTime() - now.getTime()) / 86_400_000);
    return [
      ...products.map((p) => ({
        id: p.id,
        customerCompanyId: p.customerCompany.id,
        contractNo: p.customerCompany.code,
        customer: p.customerCompany.name,
        product: p.product.name,
        expiryDate: p.amcEnd!,
        daysLeft: daysLeft(p.amcEnd!),
      })),
      ...contracts.map((c) => ({
        id: c.id,
        customerCompanyId: c.id,
        contractNo: c.code,
        customer: c.name,
        product: null as string | null,
        expiryDate: c.contractEnd!,
        daysLeft: daysLeft(c.contractEnd!),
      })),
    ].sort((a, b) => a.daysLeft - b.daysLeft);
  }

  async list(clientId: string) {
    const companies = await this.prisma.customerCompany.findMany({
      where: { clientId },
      orderBy: { name: 'asc' },
      include: {
        _count: { select: { users: true, tickets: true } },
        accountManager: MANAGER_SELECT,
        // The list's Product filter (client request).
        products: { select: { product: { select: { id: true, name: true } } } },
      },
    });
    const people = await this.listConsultantNames(clientId);
    return companies.map((c) => ({
      id: c.id,
      name: c.name,
      code: c.code,
      companyCode: c.companyCode,
      contactEmail: c.contactEmail,
      contactPerson: c.contactPerson,
      contactNumber: c.contactNumber,
      region: c.region,
      accountManagerName: managerName(c.accountManager),
      accountManagerId: c.accountManagerId,
      products: c.products.map((p) => p.product).sort((a, b) => a.name.localeCompare(b.name)),
      functionalConsultants: people.functional.get(c.id) ?? [],
      technicalConsultants: people.technical.get(c.id) ?? [],
      logoUrl: c.logoUrl,
      status: c.status,
      maxContacts: c.maxContacts,
      agreedSupportHours: c.agreedSupportHours == null ? null : Number(c.agreedSupportHours),
      supportPeriodStart: c.supportPeriodStart,
      supportPeriodEnd: c.supportPeriodEnd,
      supportAlertThresholdPct: c.supportAlertThresholdPct,
      // What the client bought, and (for AMC) which coverage model it is on — the
      // list's Type column reads both.
      clientType: c.clientType,
      contractScope: c.contractScope,
      contactCount: c._count.users,
      ticketCount: c._count.tickets,
      createdAt: c.createdAt,
    }));
  }

  /**
   * For the client list's consultant columns, per client, distinct names in
   * product order (client request: primaries only, comma-joined over products).
   * Functional: each client product's primary Functional consultant — every
   * module row's for a per-module product — falling back to the client's
   * default primary when no product has one. Technical assistance: each client
   * product's lead per ticked category (the client's own list first, else the
   * Products screen's), the same lead `categoryTeam` hands a category to.
   * Inactive people are left out. A fixed handful of queries for the whole list.
   */
  private async listConsultantNames(clientId: string) {
    const [links, functionalRows, clientTech, productTech] = await Promise.all([
      this.prisma.customerCompanyProduct.findMany({
        where: { customerCompany: { clientId } },
        orderBy: { createdAt: 'asc' },
        select: { customerCompanyId: true, productId: true, techCategories: true, product: { select: { techCategories: true } } },
      }),
      this.prisma.customerConsultant.findMany({
        where: { clientId, track: 'FUNCTIONAL', isPrimary: true },
        orderBy: { createdAt: 'asc' },
        select: { customerCompanyId: true, productId: true, userId: true },
      }),
      this.prisma.customerTechConsultant.findMany({
        where: { clientId },
        orderBy: { sortOrder: 'asc' },
        select: { customerCompanyId: true, productId: true, category: true, userId: true },
      }),
      this.prisma.productTechConsultant.findMany({
        where: { product: { clientId } },
        orderBy: { sortOrder: 'asc' },
        select: { productId: true, category: true, userId: true },
      }),
    ]);
    const ids = new Set([...functionalRows, ...clientTech, ...productTech].map((r) => r.userId));
    const users = ids.size
      ? await this.prisma.user.findMany({
          where: { id: { in: [...ids] }, clientId, isActive: true, customerCompanyId: null },
          select: { id: true, name: true, username: true },
        })
      : [];
    const nameOf = new Map(users.map((u) => [u.id, u.name?.trim() || u.username]));

    const add = (map: Map<string, string[]>, companyId: string, userId: string | undefined) => {
      const name = userId ? nameOf.get(userId) : undefined;
      if (!name) return;
      const list = map.get(companyId) ?? [];
      if (!list.includes(name)) list.push(name);
      map.set(companyId, list);
    };

    const functional = new Map<string, string[]>();
    const technical = new Map<string, string[]>();
    for (const link of links) {
      for (const r of functionalRows) {
        if (r.customerCompanyId === link.customerCompanyId && r.productId === link.productId) add(functional, link.customerCompanyId, r.userId);
      }
      const ticked = new Set(link.techCategories);
      for (const category of link.product.techCategories.filter((cat) => ticked.has(cat))) {
        const lead = [
          ...clientTech.filter((r) => r.customerCompanyId === link.customerCompanyId && r.productId === link.productId && r.category === category),
          ...productTech.filter((r) => r.productId === link.productId && r.category === category),
        ].find((r) => nameOf.has(r.userId));
        add(technical, link.customerCompanyId, lead?.userId);
      }
    }
    const hasProductPrimary = new Set(functional.keys());
    for (const r of functionalRows) {
      if (!r.productId && !hasProductPrimary.has(r.customerCompanyId)) add(functional, r.customerCompanyId, r.userId);
    }
    return { functional, technical };
  }

  /**
   * Bare id+name list of the tenant's clients, for the ticket form's client picker.
   * `list()` above is Admin-only and exposes contract/contact detail; an agent
   * raising a ticket needs to name the client and nothing more.
   */
  async ticketClients(clientId: string) {
    return this.prisma.customerCompany.findMany({
      where: { clientId, status: 'ACTIVE' },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });
  }

  private async getOwned(id: string, clientId: string) {
    const company = await this.prisma.customerCompany.findFirst({ where: { id, clientId } });
    if (!company) throw new NotFoundException('Customer company not found');
    return company;
  }

  /** One client's core details (for the client workspace page). */
  async getOne(id: string, clientId: string) {
    const c = await this.prisma.customerCompany.findFirst({ where: { id, clientId }, include: { accountManager: MANAGER_SELECT } });
    if (!c) throw new NotFoundException('Customer company not found');
    return {
      id: c.id, name: c.name, code: c.code, companyCode: c.companyCode, status: c.status, contactEmail: c.contactEmail,
      contactPerson: c.contactPerson, contactNumber: c.contactNumber, region: c.region, logoUrl: c.logoUrl,
      clientType: c.clientType, contractScope: c.contractScope, contractStart: c.contractStart, contractEnd: c.contractEnd, contractHours: c.contractHours,
      autoAssignTickets: c.autoAssignTickets,
      ticketClosers: c.ticketClosers,
      accountManagerId: c.accountManagerId, accountManagerName: managerName(c.accountManager),
    };
  }


  // ---- import / export -------------------------------------------------------

  /**
   * The client list as a spreadsheet, in the columns the importer accepts — so an
   * export can be edited and posted straight back. Built on `list()`, so the
   * sheet and the screen can never disagree about what a client's row says.
   */
  async exportSheet(clientId: string) {
    const [clients, admins, consultants] = await Promise.all([
      this.list(clientId),
      // Each client's customer admin (at most one), for the Customer admin email column.
      this.prisma.user.findMany({
        where: { clientId, customerCompanyId: { not: null }, userRoles: { some: { role: { name: CUSTOMER_ADMIN_ROLE } } } },
        select: { customerCompanyId: true, email: true },
      }),
      this.consultantRows(clientId),
    ]);
    const adminEmail = new Map(admins.map((a) => [a.customerCompanyId!, a.email]));
    return exportWorkbook([
      // First, because it is the sheet the importer reads back.
      { name: 'Clients', columns: CLIENT_COLUMNS, rows: clients.map((c) => ({ ...c, customerAdminEmail: adminEmail.get(c.id) ?? null })) },
      { name: 'Contracts', columns: CONTRACT_COLUMNS, rows: await this.contractRows(clientId) },
      {
        name: 'Consultants',
        columns: [...CONSULTANT_COLUMNS, ...techAssistanceColumns(consultants.categories)],
        rows: consultants.rows,
      },
    ], await tenantDateFormat(this.prisma, clientId));
  }

  /**
   * One row per contract, read straight off the stored terms: a shared contract
   * is one row naming the products it covers, a per-product AMC client one row
   * per product. An Implementation client has no contract and so no row.
   */
  private async contractRows(clientId: string): Promise<ContractSheetRow[]> {
    const companies = await this.prisma.customerCompany.findMany({
      where: { clientId, clientType: 'AMC' },
      orderBy: { name: 'asc' },
      include: { products: { include: { product: { select: { name: true } } } } },
    });
    const rows: ContractSheetRow[] = [];
    for (const c of companies) {
      const products = [...c.products].sort((a, b) => a.product.name.localeCompare(b.product.name));
      if (c.contractScope === 'CUSTOMER') {
        rows.push({
          clientName: c.name,
          product: products.length ? `All covered: ${products.map((p) => p.product.name).join(', ')}` : 'No products yet',
          coverage: c.contractCoverageType,
          hoursUnlimited: c.contractHoursUnlimited, hours: c.contractHours, hoursPeriod: c.contractHoursPeriod,
          visits: c.contractVisits, start: c.contractStart, end: c.contractEnd,
          amount: c.contractCoverageType === 'AMC' && c.contractMonthlyCost != null ? Number(c.contractMonthlyCost) : null,
        });
        continue;
      }
      for (const p of products) {
        const paid = p.amcType === 'PAID';
        rows.push({
          clientName: c.name,
          product: p.product.name,
          coverage: paid ? 'AMC' : 'WARRANTY',
          hoursUnlimited: paid ? p.paidAmcHoursUnlimited : p.freeAmcHoursUnlimited,
          hours: paid ? p.paidAmcHours : p.freeAmcHours,
          hoursPeriod: p.amcHoursPeriod,
          visits: paid ? p.paidAmcVisits : p.freeAmcVisits,
          start: p.amcStart ?? p.purchaseDate,
          end: p.amcEnd ?? p.warrantyEnd,
          amount: paid && p.amcMonthlyCost != null ? Number(p.amcMonthlyCost) : null,
        });
      }
    }
    return rows;
  }

  /**
   * Every client's consultant routing: its default consultants (no product) and
   * each product/module override, one row per client × product × module, names
   * per track with the primary marked. `track` null is the grid's Others column.
   */
  private async consultantRows(clientId: string): Promise<{ rows: ConsultantSheetRow[]; categories: { value: string; label: string }[] }> {
    const [assignments, companies, links, clientTech, productTech, categoryOptions] = await Promise.all([
      this.prisma.customerConsultant.findMany({ where: { clientId }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] }),
      this.prisma.customerCompany.findMany({ where: { clientId }, select: { id: true, name: true, companyCode: true } }),
      // Technical assistance (client request, export only): each client
      // product's ticked categories that the product itself still carries.
      this.prisma.customerCompanyProduct.findMany({
        where: { customerCompany: { clientId }, techCategories: { isEmpty: false } },
        select: { customerCompanyId: true, productId: true, techCategories: true, product: { select: { techCategories: true } } },
      }),
      this.prisma.customerTechConsultant.findMany({ where: { clientId }, orderBy: { sortOrder: 'asc' } }),
      this.prisma.productTechConsultant.findMany({ where: { product: { clientId } }, orderBy: { sortOrder: 'asc' } }),
      this.prisma.picklistOption.findMany({
        where: { clientId, listKey: TECH_CATEGORY_LIST }, orderBy: { sortOrder: 'asc' }, select: { value: true, label: true },
      }),
    ]);
    const ticked = links
      .map((l) => ({ ...l, categories: l.techCategories.filter((c) => l.product.techCategories.includes(c)) }))
      .filter((l) => l.categories.length);
    if (!assignments.length && !ticked.length) return { rows: [], categories: [] };
    const ids = (pick: (a: (typeof assignments)[number]) => string | null) =>
      [...new Set(assignments.map(pick).filter((x): x is string => !!x))];
    const techUserIds = [...clientTech, ...productTech].map((t) => t.userId);
    const [users, products, modules] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: [...ids((a) => a.userId), ...techUserIds] } }, select: { id: true, name: true, username: true } }),
      this.prisma.product.findMany({ where: { id: { in: [...ids((a) => a.productId), ...ticked.map((l) => l.productId)] } }, select: { id: true, name: true } }),
      this.prisma.productModule.findMany({ where: { id: { in: ids((a) => a.moduleId) } }, select: { id: true, name: true } }),
    ]);
    const userName = new Map(users.map((u) => [u.id, u.name || u.username]));
    const productName = new Map(products.map((p) => [p.id, p.name]));
    const moduleName = new Map(modules.map((m) => [m.id, m.name]));
    const companyName = new Map(companies.map((c) => [c.id, c.name]));
    // The import matches on this: the company code, else the name.
    const companyKey = new Map(companies.map((c) => [c.id, c.companyCode?.trim() || c.name]));

    const groups = new Map<string, ConsultantSheetRow & { T: string[]; F: string[]; O: string[] }>();
    for (const a of assignments) {
      const key = `${a.customerCompanyId}|${a.productId ?? ''}|${a.moduleId ?? ''}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          client: companyKey.get(a.customerCompanyId) ?? '',
          clientName: companyName.get(a.customerCompanyId) ?? '',
          product: a.productId ? productName.get(a.productId) ?? '(removed product)' : DEFAULT_CONSULTANTS_PRODUCT,
          module: a.moduleId ? moduleName.get(a.moduleId) ?? '(removed module)' : a.productId ? 'All modules' : '—',
          technical: '', functional: '', others: '', T: [], F: [], O: [],
        };
        groups.set(key, g);
      }
      const name = `${userName.get(a.userId) ?? 'Unknown user'}${a.isPrimary ? ' (primary)' : ''}`;
      (a.track === 'TECHNICAL' ? g.T : a.track === 'FUNCTIONAL' ? g.F : g.O).push(name);
    }
    const isDefault = (r: ConsultantSheetRow) => r.product === DEFAULT_CONSULTANTS_PRODUCT;
    const rows: (ConsultantSheetRow & { companyId?: string; productId?: string | null })[] = [...groups.entries()]
      .map(([key, { T, F, O, ...r }]) => {
        const [companyId, productId] = key.split('|');
        return { ...r, technical: T.join(', '), functional: F.join(', '), others: O.join(', '), companyId, productId: productId || null };
      })
      .sort((a, b) =>
        a.clientName.localeCompare(b.clientName)
        || Number(isDefault(b)) - Number(isDefault(a))
        || a.product.localeCompare(b.product)
        || a.module.localeCompare(b.module));

    // Technical assistance goes on each client product's first row; a client
    // product with categories but no consultant rows gets a row of its own
    // (the consultants import skips a row naming no consultants). A cell lists
    // the client's own consultants for the category, lead first; with none of
    // its own the category uses the product's list, and says so; with nobody
    // anywhere the cell stays blank, and a client product with nothing to
    // show gets no row.
    const named = (list: { userId: string }[]) =>
      list.map((t, i) => `${userName.get(t.userId) ?? 'Unknown user'}${i === 0 ? ' (lead)' : ''}`).join(', ');
    const used = new Set<string>();
    for (const l of ticked) {
      const ta: Record<string, string> = {};
      for (const cat of l.categories) {
        const own = clientTech.filter((t) => t.customerCompanyId === l.customerCompanyId && t.productId === l.productId && t.category === cat);
        const base = productTech.filter((t) => t.productId === l.productId && t.category === cat);
        const cell = own.length ? named(own) : base.length ? `${named(base)} — product's list` : '';
        if (!cell) continue;
        ta[cat] = cell;
        used.add(cat);
      }
      if (!Object.keys(ta).length) continue;
      const first = rows.find((r) => r.companyId === l.customerCompanyId && r.productId === l.productId);
      if (first) { first.ta = ta; continue; }
      rows.push({
        client: companyKey.get(l.customerCompanyId) ?? '', clientName: companyName.get(l.customerCompanyId) ?? '',
        product: productName.get(l.productId) ?? '(removed product)', module: 'All modules',
        technical: '', functional: '', others: '', ta, companyId: l.customerCompanyId, productId: l.productId,
      });
    }
    rows.sort((a, b) =>
      a.clientName.localeCompare(b.clientName)
      || Number(isDefault(b)) - Number(isDefault(a))
      || a.product.localeCompare(b.product)
      || a.module.localeCompare(b.module));
    const labels = new Map(categoryOptions.map((o) => [o.value, o.label]));
    const categories = [...used]
      .sort((a, b) => categoryOptions.findIndex((o) => o.value === a) - categoryOptions.findIndex((o) => o.value === b))
      .map((value) => ({ value, label: labels.get(value) ?? value }));
    return { rows: rows.map(({ companyId: _c, productId: _p, ...r }) => r), categories };
  }

  /** The blank template: the same columns, minus the ones an import cannot set. */
  importTemplate() {
    return importTemplate('Clients', CLIENT_COLUMNS, CLIENT_IMPORT_NOTES);
  }

  /**
   * Bulk add/update from a spreadsheet, matched on code and falling back to name.
   *
   * Every row goes through the ordinary `create` / `update`, so the company-code
   * check applies exactly as it does on the form — an import is a fast way to
   * type, not a second way in. Rows run **serially**: two rows carrying the same
   * new company code have to see each other, which a `Promise.all` would race past.
   */
  async importSheet(clientId: string, actorId: string, file?: Express.Multer.File): Promise<ImportResult> {
    const records = readSheet(file);
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [], notes: [] };
    // Customer admins this import created — welcomed later from the Clients
    // screen's Send welcome emails, never by the import (client request).
    const newAdmins: { companyId: string; email: string }[] = [];

    const column = (header: string) => CLIENT_COLUMNS.find((c) => c.header === header)!;
    const COLS = {
      adminEmail: column('Customer admin email'),
      name: column('Client name'),
      companyCode: column('Company code'),
      code: column('Code'),
      contactPerson: column('Contact person'),
      contactEmail: column('Contact email'),
      contactNumber: column('Contact number'),
      region: column('Region'),
      accountManager: column('Account manager'),
      maxContacts: column('Max contacts'),
      status: column('Status'),
      clientType: column('Client type'),
    };

    // Account manager candidates, once: internal staff, named in a sheet by
    // employee ID, full name or username. Only an active one may be assigned.
    const staff = await this.prisma.user.findMany({
      where: { clientId, customerCompanyId: null },
      select: { id: true, employeeId: true, name: true, username: true, email: true, isActive: true },
    });
    const staffBy = new Map<string, typeof staff>();
    for (const u of staff) {
      for (const key of new Set([u.employeeId, u.name, u.username, u.email].map((k) => k?.trim().toLowerCase()).filter(Boolean) as string[])) {
        staffBy.set(key, [...(staffBy.get(key) ?? []), u]);
      }
    }

    for (const [i, record] of records.entries()) {
      const line = i + 2; // the header is row 1, so a sheet row is its index + 2
      try {
        // A trailing blank row is the normal shape of a hand-edited sheet, not an error.
        if (!Object.values(record).some((v) => asText(v))) continue;

        const read = rowReader(record);
        const cell = (c: keyof typeof COLS) => asText(read(COLS[c]));
        const name = cell('name');
        const companyCode = cell('companyCode');

        // An account manager who can't be linked leaves the field blank and is
        // reported — the rest of the row still saves (client request).
        let managerNote: string | null = null;
        const managerCell = cell('accountManager');
        let accountManagerId: string | null | undefined;
        if (managerCell) {
          if (['none', '-'].includes(managerCell.toLowerCase())) accountManagerId = null;
          else {
            const hits = staffBy.get(managerCell.toLowerCase()) ?? [];
            const active = hits.filter((u) => u.isActive);
            if (active.length === 1) accountManagerId = active[0].id;
            else managerNote = `Account manager "${managerCell}" left blank — ${
              !hits.length ? 'no staff user has that name, employee ID, username or email'
                : active.length > 1 ? 'more than one staff user has that name; use their employee ID'
                : 'that user is inactive'
            }. The rest of the row was saved.`;
          }
        }
        const code = cell('code');

        // Company code is unique per tenant, so it is the surest match key.
        const byCompanyCode = companyCode
          ? await this.prisma.customerCompany.findFirst({
              where: { clientId, companyCode: { equals: companyCode, mode: 'insensitive' } },
              select: { id: true, clientType: true, contactEmail: true },
            })
          : null;

        // The company code is the only match key (client request): names and
        // Short names may repeat across clients, so matching on either merged
        // different companies (SSP's two "Dilogue"s). A row with a blank or new
        // company code adds a client.
        const matched = byCompanyCode;

        // A blank cell on an update means "leave it alone", so only the columns
        // the sheet actually carries are sent — the DTO's undefined-skips-the-field
        // rule does the rest.
        // The client's customer admin, by email (client request): username = the
        // email, full name = the Contact person, a generated temporary password.
        const adminEmail = cell('adminEmail').toLowerCase();
        const adminEmailOk = !adminEmail || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail);

        const fields: Record<string, unknown> = {};
        if (code) fields.code = code;
        if (companyCode) fields.companyCode = companyCode;
        for (const key of ['contactPerson', 'contactEmail', 'contactNumber', 'region'] as const) {
          const v = cell(key);
          if (v) fields[key] = v;
        }
        // A blank Contact email takes the admin's — on an existing client only
        // when it has none (a blank cell never clears or replaces a stored value).
        if (!fields.contactEmail && adminEmail && adminEmailOk && !matched?.contactEmail?.trim()) {
          fields.contactEmail = adminEmail;
        }

        const max = cell('maxContacts');
        if (max) {
          const n = Number(max);
          if (!Number.isInteger(n) || n < 1 || n > 50) {
            throw new BadRequestException(`Max contacts: "${max}" is not a whole number between 1 and 50`);
          }
          fields.maxContacts = n;
        }

        const status = asEnum(read(COLS.status), CLIENT_STATUSES, CLIENT_STATUS_LABELS, 'Status');
        if (status) fields.status = status;

        // Client type is chosen when a client is added. An existing client keeps
        // its own; a cell that would change it is refused, never silently dropped.
        const clientType = asEnum(read(COLS.clientType), CLIENT_TYPES, CLIENT_TYPE_LABELS, 'Client type');

        if (matched) {
          if (clientType && clientType !== matched.clientType) {
            throw new BadRequestException(
              `Client type can't be changed by import — this client is ${CLIENT_TYPE_LABELS[matched.clientType as ClientType] ?? matched.clientType}. Change it on the client's own screen.`,
            );
          }
          if (name) fields.name = name;
          if (accountManagerId !== undefined) fields.accountManagerId = accountManagerId;
          await this.update(matched.id, fields as UpdateCompanyDto, clientId, actorId);
          result.updated += 1;
          if (adminEmail) await this.importAdmin(matched.id, adminEmail, adminEmailOk, cell('contactPerson'), clientId, actorId, line, result, newAdmins);
        } else {
          if (!name) throw new BadRequestException('Client name is required to add a new client');
          if (clientType) fields.clientType = clientType;
          const created = await this.create({ ...fields, name } as CreateCompanyDto, clientId, actorId);
          // The account manager is not a create field; it goes on straight after.
          if (accountManagerId) await this.update(created.id, { accountManagerId }, clientId, actorId);
          result.created += 1;
          if (adminEmail) await this.importAdmin(created.id, adminEmail, adminEmailOk, cell('contactPerson'), clientId, actorId, line, result, newAdmins);
        }
        if (managerNote) result.errors.push({ row: line, message: managerNote });
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: line, message: errorText(e) });
      }
    }

    if (newAdmins.length) {
      // The Organization screen decides whether an import welcomes them itself.
      const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { welcomeEmailsOnImport: true } });
      if (org?.welcomeEmailsOnImport) {
        const queued = await this.queueWelcomeSends(clientId, newAdmins.map((a) => a.companyId), actorId);
        result.notes!.push({ message: `${newAdmins.length} customer admin login(s) created — ${queued} welcome email(s) going out now, about one a second.` });
      } else {
        result.notes!.push({
          message: `${newAdmins.length} customer admin login(s) created. No email has gone out — send their welcome emails from Send welcome emails on the Clients screen (or switch on welcome emails on import on the Organization screen).`,
        });
      }
    }
    return result;
  }

  /**
   * One import row's customer admin (client request): a client with none gets
   * one; a client whose admin has a *different* email has that admin unlinked
   * and the new one added — the old login is deleted when it was never sent a
   * welcome and holds nothing (`assertUserDeletable`), else kept, unlinked.
   * Same checks as the Customer admin card (unique username/email, the
   * client's contact limit). Nothing is emailed: the welcome goes from the
   * Clients screen. Whatever stops it is noted — the client is already saved.
   */
  private async importAdmin(
    companyId: string, email: string, emailOk: boolean, fullName: string,
    clientId: string, actorId: string, line: number,
    result: ImportResult, newAdmins: { companyId: string; email: string }[],
  ) {
    const note = (message: string) => { result.notes!.push({ row: line, message }); };
    if (!emailOk) return note(`Customer admin email "${email}" is not a valid email address — no customer admin created.`);
    const existing = await currentCustomerAdmin(this.prisma, companyId);
    let replaced: string | null = null;
    if (existing) {
      const holder = await this.prisma.user.findUnique({ where: { id: existing.id }, select: { email: true, welcomeSentAt: true } });
      if (holder?.email?.toLowerCase() === email) return; // the same admin again (a re-import)
      // Checked before the old admin goes, so a refusal leaves the client as it was.
      const clash = await this.prisma.user.findFirst({ where: { OR: [{ username: email }, { email }] }, select: { id: true } });
      if (clash) return note(`Customer admin not changed: ${email} is already used by another login.`);
      const oldName = existing.name?.trim() || existing.username;
      await this.prisma.user.update({ where: { id: existing.id }, data: { customerCompanyId: null, updatedBy: actorId } });
      let removed = false;
      if (!holder?.welcomeSentAt) {
        try {
          await assertUserDeletable(this.prisma, existing.id, oldName);
          await this.prisma.user.delete({ where: { id: existing.id } });
          removed = true;
        } catch { /* holds work, or a link blocks it: kept, unlinked */ }
      }
      replaced = `${oldName} (${holder?.email ?? 'no email'}) ${removed ? 'removed' : 'unlinked'}`;
    }
    try {
      const company = await this.getOwned(companyId, clientId);
      const count = await this.prisma.user.count({ where: { customerCompanyId: companyId } });
      if (count >= company.maxContacts) {
        throw new BadRequestException(`the client has reached its limit of ${company.maxContacts} contact users`);
      }
      const admin = await this.resolveAdminInput({ username: email, email, password: temporaryPassword() }, clientId);
      await this.attachAdmin(companyId, admin!, clientId, actorId, { name: fullName, deferWelcome: true });
      newAdmins.push({ companyId, email });
      if (replaced) note(`Customer admin changed to ${email}; ${replaced}.`);
    } catch (e) {
      note(`${replaced ? `Previous admin ${replaced}, but` : 'Client saved, but'} no customer admin was created for ${email}: ${errorText(e)}.`);
    }
  }

  // Replace the set of products a company uses (validates ownership).
  private async setProducts(companyId: string, productIds: string[], clientId: string) {
    const valid = await this.prisma.product.findMany({ where: { id: { in: productIds }, clientId }, select: { id: true } });
    await this.prisma.customerCompanyProduct.deleteMany({ where: { customerCompanyId: companyId } });
    if (valid.length) {
      await this.prisma.customerCompanyProduct.createMany({
        data: valid.map((p) => ({ customerCompanyId: companyId, productId: p.id })),
      });
    }
  }

  async getProducts(companyId: string, clientId: string) {
    await this.getOwned(companyId, clientId);
    const links = await this.prisma.customerCompanyProduct.findMany({ where: { customerCompanyId: companyId } });
    return links.map((l) => l.productId);
  }

  /**
   * Products (with modules, no consultant detail) a viewer may raise tickets for.
   * Always scoped to one customer company — the products actually assigned to it,
   * never the whole catalogue. A customer's company is their own; staff pass the
   * client they picked on the ticket form, so with no client chosen there is
   * nothing to offer yet.
   */
  /**
   * The tenant's whole active catalogue, for an INTERNAL ticket — one raised with
   * no client on it, so no customer contract scopes the list. Same projection as
   * `ticketProducts` so the ticket form renders both the same way.
   */
  internalTicketProducts(clientId: string) {
    return this.prisma.product.findMany({
      where: { clientId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }],
      select: { id: true, name: true, code: true, autoAssign: true, consultantMode: true, tracks: true, modules: { select: { id: true, name: true, tracks: true }, orderBy: [{ sortOrder: 'asc' }] } },
    });
  }

  async ticketProducts(clientId: string, customerCompanyId: string | null) {
    if (!customerCompanyId) return [];
    // Only products whose AMC is still active — expired/terminated ones drop off.
    const links = await this.prisma.customerCompanyProduct.findMany({ where: { customerCompanyId, status: 'ACTIVE' } });
    if (links.length === 0) return [];
    const products = await this.prisma.product.findMany({
      where: { clientId, isActive: true, id: { in: links.map((l) => l.productId) } },
      orderBy: [{ sortOrder: 'asc' }],
      select: { id: true, name: true, code: true, autoAssign: true, consultantMode: true, tracks: true, modules: { select: { id: true, name: true, tracks: true }, orderBy: [{ sortOrder: 'asc' }] } },
    });
    // Modules switched off for this client stay listed, flagged `inactive`, and a
    // product with every module switched off is flagged `inactiveForClient`, so
    // the form shows them greyed with the reason (client request) —
    // `TicketsService.create` still refuses both.
    const link = new Map(links.map((l) => [l.productId, l]));
    return products.map((p) => {
      const l = link.get(p.id);
      const ids = p.modules.map((m) => m.id);
      const off = offModules(ids, l?.inactiveModuleIds ?? [], !!l?.switchedOff);
      return {
        ...p,
        inactiveForClient: productOffForClient(ids, off, !!l?.switchedOff),
        modules: p.modules.map((m) => ({ ...m, inactive: off.includes(m.id) })),
      };
    });
  }

  /**
   * `requireAdmin` is set by the New Client form's route alone: a client created
   * there must come with its customer admin, or nobody can ever log in for it.
   * The spreadsheet import calls this without it — a sheet row has no login to
   * give — and such a client gets its admin from the Edit dialog afterwards.
   */
  async create(dto: CreateCompanyDto, clientId: string, actorId: string, { requireAdmin = false } = {}) {
    // Names may repeat (client request) — only the company code is unique.
    // Everything about the admin is checked before the company is written, so a
    // bad admin never leaves an admin-less client behind.
    const admin = await this.resolveAdminInput(
      { userId: dto.adminUserId, username: dto.adminUsername, email: dto.adminEmail, password: dto.adminPassword },
      clientId,
    );
    if (!admin && requireAdmin) {
      throw new BadRequestException('A client needs a customer admin — create a new one or link an existing one');
    }

    // The company code is typed (client request) — optional, and unique per tenant.
    const companyCode = await this.typedCompanyCode(clientId, dto.companyCode);
    const company = await this.prisma.$transaction(async (tx) => {
      return tx.customerCompany.create({
        data: {
          clientId,
          name: dto.name,
          code: dto.code,
          companyCode,
          contactEmail: dto.contactEmail,
          contactPerson: dto.contactPerson,
          contactNumber: dto.contactNumber,
          region: dto.region?.trim() || null,
          maxContacts: dto.maxContacts ?? 5,
          status: dto.status ?? 'ACTIVE',
          ...(dto.clientType ? { clientType: dto.clientType } : {}),
          agreedSupportHours: dto.agreedSupportHours ?? null,
          supportPeriodStart: dto.supportPeriodStart ? new Date(dto.supportPeriodStart) : null,
          supportPeriodEnd: dto.supportPeriodEnd ? new Date(dto.supportPeriodEnd) : null,
          supportAlertThresholdPct: dto.supportAlertThresholdPct ?? 70,
          createdBy: actorId,
          updatedBy: actorId,
        },
      });
    });

    if (admin) await this.attachAdmin(company.id, admin, clientId, actorId);

    if (dto.productIds) await this.setProducts(company.id, dto.productIds, clientId);
    return company;
  }

  // ---- Customer admin (one per client) ----------------------------------------

  /**
   * Validates an admin hand-off without writing anything: either an existing
   * user to link (`userId` + a temporary password) or a new login to create
   * (username + email + password), never both. Returns null when nothing was
   * asked for. Both carry a password: a linked user's is reset to the one typed,
   * because the welcome email always gives the admin a temporary password.
   */
  private async resolveAdminInput(input: CustomerAdminDto, clientId: string) {
    const wantsNew = !!(input.username || input.email);
    if (input.userId && wantsNew) {
      throw new BadRequestException('Either link an existing customer admin or create a new one — not both');
    }
    if (input.userId) {
      if (!input.password) throw new BadRequestException('Enter a temporary password for the linked customer admin');
      await this.linkableAdmin(input.userId, clientId);
      return { userId: input.userId, password: input.password } as const;
    }
    if (!wantsNew && !input.password) return null;
    if (!(input.username && input.email && input.password)) {
      throw new BadRequestException('Provide username, email and password for the customer admin');
    }
    const clash = await this.prisma.user.findFirst({
      where: { OR: [{ username: input.username }, { email: input.email }] },
    });
    if (clash) throw new ConflictException('Admin username or email already exists');
    return { username: input.username, email: input.email, password: input.password } as const;
  }

  /**
   * A user who may be linked: an active `CustomerAdmin` of this tenant that no
   * client holds yet. One already linked elsewhere is refused rather than moved,
   * since moving them would silently leave that client with no admin.
   */
  private async linkableAdmin(userId: string, clientId: string) {
    const user = await this.prisma.user.findFirst({
      where: {
        id: userId,
        clientId,
        isActive: true,
        customerCompanyId: null,
        userRoles: { some: { role: { name: CUSTOMER_ADMIN_ROLE } } },
      },
      select: { id: true },
    });
    if (!user) {
      throw new BadRequestException('Pick an active customer admin who is not linked to a client yet');
    }
    return user;
  }

  /** Writes a validated admin onto a client — links the existing user or creates the new login. */
  private async attachAdmin(
    companyId: string,
    admin: NonNullable<Awaited<ReturnType<CustomerCompaniesService['resolveAdminInput']>>>,
    clientId: string,
    actorId: string,
    /** `name`: a new login's full name. `deferWelcome`: the caller sends it (the import queues them). */
    opts: { name?: string | null; deferWelcome?: boolean } = {},
  ): Promise<string> {
    if ('userId' in admin) {
      const linked = await this.prisma.user.update({
        where: { id: admin.userId },
        data: {
          customerCompanyId: companyId,
          passwordHash: await bcrypt.hash(admin.password, 12),
          updatedBy: actorId,
        },
        select: { id: true },
      });
      if (!opts.deferWelcome) this.sendWelcome(companyId, linked.id, clientId, admin.password, true);
      return linked.id;
    }
    const roleId = await this.customerAdminRoleId(clientId);
    const passwordHash = await bcrypt.hash(admin.password, 12);
    const created = await this.prisma.user.create({
      data: {
        username: admin.username,
        email: admin.email,
        ...(opts.name?.trim() ? { name: opts.name.trim() } : {}),
        passwordHash,
        clientId,
        customerCompanyId: companyId,
        createdBy: actorId,
        updatedBy: actorId,
        userRoles: { create: [{ roleId, createdBy: actorId }] },
      },
      select: { id: true },
    });
    if (!opts.deferWelcome) this.sendWelcome(companyId, created.id, clientId, admin.password, false);
    return created.id;
  }

  /**
   * Welcomes a client's new customer admin by email. Not awaited — like ticket
   * emails, it never holds up the screen, and a send that fails is logged rather
   * than undoing the client that was just created. `temporaryPassword` is the
   * one typed on the form — a new login's, or the one a linked login was reset
   * to — held only for this send, never logged.
   */
  private sendWelcome(companyId: string, userId: string, clientId: string, temporaryPassword: string, existingLogin: boolean) {
    this.deliverWelcome(companyId, userId, clientId, temporaryPassword, existingLogin)
      .catch((e) => this.logger.error(`Welcome email for client ${companyId} failed: ${e?.message ?? e}`));
  }

  /**
   * The welcome email itself, stamping `welcomeSentAt` once it has gone. Throws
   * when the send fails, so a queue can retry it; false when there was nothing
   * to send to (no email, no SMTP).
   */
  private async deliverWelcome(companyId: string, userId: string, clientId: string, temporaryPassword: string, existingLogin: boolean): Promise<boolean> {
    const [user, company, provider] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { username: true, name: true, email: true } }),
      this.prisma.customerCompany.findUnique({ where: { id: companyId }, select: { name: true } }),
      this.prisma.client.findUnique({ where: { id: clientId }, select: { name: true } }),
    ]);
    if (!user?.email || !company || !provider) return false;
    if (!(await this.mailer.isConfigured(clientId))) {
      this.logger.warn(`Welcome email to ${company.name}'s admin skipped: SMTP is not configured`);
      return false;
    }
    const portalUrl = process.env.FRONTEND_URL ?? null;
    const loginUrl = portalUrl ? `${portalUrl.replace(/\/$/, '')}/login` : null;
    // The words are the tenant's "Other" email template (client request).
    const mail = await this.emailTemplates.render(clientId, 'CLIENT_ADMIN_WELCOME', 'CLIENT_ADMIN', {
      variant: existingLogin ? 'existingLogin' : 'newLogin',
      vars: { company: company.name, provider: provider.name, loginUrl, username: user.username, email: user.email, password: temporaryPassword },
      greetName: user.name, fallbackGreeting: 'Customer', linkUrl: loginUrl, orgName: provider.name,
    });
    await this.mailer.sendMail({ to: user.email, ...mail }, clientId);
    await this.prisma.user.update({ where: { id: userId }, data: { welcomeSentAt: new Date() } });
    return true;
  }

  /** Clients whose welcome email is being sent right now — a second click skips them. */
  private readonly welcomeInFlight = new Set<string>();

  /**
   * The Clients screen's Send welcome emails list (client request): every
   * client with a customer admin — for an Admin all, for anyone else the
   * clients they are account manager of.
   */
  async welcomeList(clientId: string, viewer: { id: string; roles: string[] }) {
    const companies = await this.prisma.customerCompany.findMany({
      where: { clientId, ...(viewer.roles.includes('Admin') ? {} : { accountManagerId: viewer.id }) },
      orderBy: { name: 'asc' },
      select: {
        id: true, name: true, companyCode: true, status: true,
        users: {
          where: { userRoles: { some: { role: { name: CUSTOMER_ADMIN_ROLE } } } },
          select: { id: true, name: true, username: true, email: true, welcomeSentAt: true },
          take: 1,
        },
      },
    });
    return companies
      .filter((c) => c.users.length)
      .map(({ users: [admin], ...c }) => ({
        ...c, sending: this.welcomeInFlight.has(c.id),
        admin: { name: admin.name?.trim() || admin.username, email: admin.email, welcomeSentAt: admin.welcomeSentAt },
      }));
  }

  /**
   * Sends the welcome email to the chosen clients' admins — none chosen = every
   * listed client not yet sent one. Each send carries a new temporary password,
   * stored only once the email has gone (the old one can't be put in an email:
   * only its hash is kept), so a failed send changes nothing. Sent one at a time
   * in the background, about a second apart, each tried up to three times —
   * mail providers refuse a burst.
   */
  async sendWelcomes(clientId: string, viewer: { id: string; roles: string[] }, companyIds?: string[]) {
    const list = await this.welcomeList(clientId, viewer);
    const wanted = companyIds?.length
      ? list.filter((c) => companyIds.includes(c.id))
      : list.filter((c) => !c.admin.welcomeSentAt);
    if (companyIds?.length && wanted.length !== new Set(companyIds).size) {
      throw new ForbiddenException('Some of those clients are not yours to send to, or have no customer admin');
    }
    const queued = await this.queueWelcomeSends(clientId, wanted.filter((c) => c.admin.email).map((c) => c.id), viewer.id);
    return { queued, skipped: wanted.length - queued };
  }

  /**
   * Queues the welcome email for these clients' admins — skipping any already
   * being sent — and returns how many were queued. Shared by Send welcome
   * emails and an import with welcome emails switched on.
   */
  private async queueWelcomeSends(clientId: string, companyIds: string[], actorId: string): Promise<number> {
    const companies = await this.prisma.customerCompany.findMany({
      where: { clientId, id: { in: companyIds } }, select: { id: true, name: true },
    });
    const queue = companies.filter((c) => !this.welcomeInFlight.has(c.id));
    for (const c of queue) this.welcomeInFlight.add(c.id);

    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    void (async () => {
      let sent = 0;
      for (const c of queue) {
        try {
          const admin = await currentCustomerAdmin(this.prisma, c.id);
          if (!admin) continue;
          const password = temporaryPassword();
          for (const [attempt, pause] of [0, 5_000, 15_000].entries()) {
            if (pause) await wait(pause);
            try {
              if (await this.deliverWelcome(c.id, admin.id, clientId, password, false)) {
                await this.prisma.user.update({ where: { id: admin.id }, data: { passwordHash: await bcrypt.hash(password, 12), updatedBy: actorId } });
                sent++;
              }
              break;
            } catch (e) {
              if (attempt === 2) this.logger.error(`Welcome email to ${c.name}'s admin failed after 3 tries: ${(e as Error)?.message ?? e}`);
            }
          }
        } finally {
          this.welcomeInFlight.delete(c.id);
        }
        await wait(1_100);
      }
      this.logger.log(`Send welcome emails: ${sent} of ${queue.length} sent`);
    })();
    return queue.length;
  }

  /** The tenant's customer admins not yet linked to any client — the Link picker's options. */
  async availableAdmins(clientId: string) {
    return this.prisma.user.findMany({
      where: {
        clientId,
        isActive: true,
        customerCompanyId: null,
        userRoles: { some: { role: { name: CUSTOMER_ADMIN_ROLE } } },
      },
      select: { id: true, username: true, name: true, email: true },
      orderBy: { username: 'asc' },
    });
  }

  /** Gives an admin-less client its admin, linked or newly created. */
  async setAdmin(companyId: string, dto: CustomerAdminDto, clientId: string, actorId: string) {
    const company = await this.getOwned(companyId, clientId);
    await assertNoCustomerAdmin(this.prisma, companyId);
    const admin = await this.resolveAdminInput(dto, clientId);
    if (!admin) throw new BadRequestException('Create a new customer admin or link an existing one');
    const count = await this.prisma.user.count({ where: { customerCompanyId: companyId } });
    if (count >= company.maxContacts) {
      throw new BadRequestException(`This company has reached its limit of ${company.maxContacts} contact users`);
    }
    await this.attachAdmin(companyId, admin, clientId, actorId);
    return { message: 'Customer admin set' };
  }

  /**
   * Detaches the client's admin so another can take the seat. The user is kept,
   * unlinked, and can be linked again; tickets they raised keep their own
   * `customerCompanyId`, so the client's history stays with the client.
   */
  async unlinkAdmin(companyId: string, clientId: string, actorId: string) {
    await this.getOwned(companyId, clientId);
    const admin = await this.prisma.user.findFirst({
      where: { customerCompanyId: companyId, userRoles: { some: { role: { name: CUSTOMER_ADMIN_ROLE } } } },
      select: { id: true },
    });
    if (!admin) throw new NotFoundException('This client has no customer admin');
    await this.prisma.user.update({
      where: { id: admin.id },
      data: { customerCompanyId: null, updatedBy: actorId },
    });
    return { message: 'Customer admin unlinked' };
  }

  /**
   * A typed company code, trimmed — null when blank. Any letters or digits are
   * accepted, but no two clients of a tenant may share one (ignoring case).
   */
  private async typedCompanyCode(clientId: string, value: string | null | undefined, exceptId?: string) {
    const code = value?.trim() || null;
    if (!code) return null;
    const taken = await this.prisma.customerCompany.findFirst({
      where: { clientId, companyCode: { equals: code, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { name: true },
    });
    if (taken) throw new ConflictException(`Company code ${code} already exists (${taken.name})`);
    return code;
  }

  async update(id: string, dto: UpdateCompanyDto, clientId: string, actorId: string) {
    const current = await this.getOwned(id, clientId);
    if (dto.status !== undefined && !['ACTIVE', 'INACTIVE'].includes(dto.status)) {
      throw new BadRequestException('Status must be ACTIVE or INACTIVE');
    }
    // Deactivating waits for the client's open tickets and CRs (client request).
    if (dto.status === 'INACTIVE' && current.status !== 'INACTIVE') {
      await assertNoOpenWork(this.prisma, clientId, id, 'deactivate');
    }
    const { productIds, supportPeriodStart, supportPeriodEnd, accountManagerId, companyCode, ...rest } = dto;
    // Absent leaves it be; empty clears it; a code another client holds is refused.
    const typedCode = companyCode !== undefined ? await this.typedCompanyCode(clientId, companyCode, id) : undefined;
    if (accountManagerId) await assertAssignableManager(this.prisma, accountManagerId, clientId, 'account manager');
    // Re-arm the "hours low" alert whenever the pool is (re)configured, so a new
    // period or a raised cap can trigger a fresh alert.
    const poolChanged = ['agreedSupportHours', 'supportPeriodStart', 'supportPeriodEnd', 'supportAlertThresholdPct']
      .some((k) => k in dto);
    const company = await this.prisma.customerCompany.update({
      where: { id },
      data: {
        ...rest,
        ...(supportPeriodStart !== undefined ? { supportPeriodStart: supportPeriodStart ? new Date(supportPeriodStart) : null } : {}),
        ...(supportPeriodEnd !== undefined ? { supportPeriodEnd: supportPeriodEnd ? new Date(supportPeriodEnd) : null } : {}),
        ...(poolChanged ? { supportAlertSentAt: null } : {}),
        // Absent leaves it be; empty or null clears it.
        ...(accountManagerId !== undefined ? { accountManagerId: accountManagerId || null } : {}),
        // Absent leaves it be; empty clears it.
        ...(typedCode !== undefined ? { companyCode: typedCode } : {}),
        ...(rest.region !== undefined ? { region: rest.region?.trim() || null } : {}),
        ...(rest.ticketClosers ? { ticketClosers: [...new Set(rest.ticketClosers)] } : {}),
        updatedBy: actorId,
      },
    });
    if (productIds) await this.setProducts(id, productIds, clientId);
    return company;
  }

  // ---- Logo (same convention as Client.logoUrl: a path under /uploads/logos) --

  async setLogo(id: string, logoUrl: string, clientId: string, actorId: string) {
    const company = await this.getOwned(id, clientId);
    if (company.logoUrl) await this.deleteLogoFile(company.logoUrl);
    await this.prisma.customerCompany.update({ where: { id }, data: { logoUrl, updatedBy: actorId } });
    return this.getOne(id, clientId);
  }

  async removeLogo(id: string, clientId: string, actorId: string) {
    const company = await this.getOwned(id, clientId);
    if (company.logoUrl) await this.deleteLogoFile(company.logoUrl);
    await this.prisma.customerCompany.update({ where: { id }, data: { logoUrl: null, updatedBy: actorId } });
    return this.getOne(id, clientId);
  }

  private async deleteLogoFile(logoUrl: string) {
    try {
      await unlink(join(process.cwd(), logoUrl.replace(/^\//, '')));
    } catch {
      // best-effort cleanup — file may already be gone
    }
  }

  /**
   * A client with open tickets cannot be deleted (client request). "Open" is any
   * ticket whose status label is not Resolved, Closed, Rejected or Duplicate —
   * the same settled set the ticket screens use. Labels are read from the
   * tenant's `ticketStatus` list, since the stored value may differ from them.
   */
  private async assertNoOpenTickets(companyId: string, clientId: string) {
    const settled = new Set(['resolved', 'closed', 'rejected', 'duplicate']);
    const options = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: 'ticketStatus' },
      select: { value: true, label: true },
    });
    const labelOf = new Map(options.map((o) => [o.value, o.label]));
    const isSettled = (status: string) => settled.has((labelOf.get(status) ?? status).trim().toLowerCase());

    const tickets = await this.prisma.ticket.findMany({
      where: { clientId, customerCompanyId: companyId },
      select: { ticketNumber: true, ticketStatus: true },
      orderBy: { createdAt: 'desc' },
    });
    const open = tickets.filter((t) => !isSettled(t.ticketStatus));
    if (open.length === 0) return;
    const shown = open.slice(0, 5).map((t) => t.ticketNumber).join(', ');
    const more = open.length > 5 ? `, … +${open.length - 5} more` : '';
    throw new ConflictException(
      `This client has ${open.length} open ticket${open.length === 1 ? '' : 's'} (${shown}${more}). Resolve or close them before deleting the client.`,
    );
  }

  async remove(id: string, clientId: string) {
    await this.getOwned(id, clientId);
    await this.assertNoOpenTickets(id, clientId);
    const contacts = await this.prisma.user.count({ where: { customerCompanyId: id } });
    if (contacts > 0) {
      throw new BadRequestException('Remove the company’s contact users before deleting it');
    }
    await assertNoOpenWork(this.prisma, clientId, id, 'delete');
    // Tickets keep their history; the FK is ON DELETE SET NULL.
    await this.prisma.customerCompany.delete({ where: { id } });
    return { message: 'Customer company deleted' };
  }

  // ---- Contacts (external login users of a company) --------------------------

  async listContacts(companyId: string, clientId: string) {
    await this.getOwned(companyId, clientId);
    const users = await this.prisma.user.findMany({
      where: { customerCompanyId: companyId },
      select: {
        id: true, username: true, name: true, email: true, isActive: true, createdAt: true,
        userRoles: { select: { role: { select: { name: true } } } },
      },
      orderBy: { username: 'asc' },
    });
    // The admin is flagged so the Edit dialog can tell an admin-less client apart.
    return users.map(({ userRoles, ...u }) => ({
      ...u,
      isAdmin: userRoles.some((ur) => ur.role.name === CUSTOMER_ADMIN_ROLE),
    }));
  }

  async addContact(companyId: string, dto: CreateContactDto, clientId: string, actorId: string) {
    const company = await this.getOwned(companyId, clientId);

    const count = await this.prisma.user.count({ where: { customerCompanyId: companyId } });
    if (count >= company.maxContacts) {
      throw new BadRequestException(`This company has reached its limit of ${company.maxContacts} contact users`);
    }

    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ username: dto.username }, { email: dto.email }] },
    });
    if (existing) throw new ConflictException('Username or email already exists');

    const roleId = await this.customerRoleId(clientId);
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const user = await this.prisma.user.create({
      data: {
        username: dto.username,
        email: dto.email,
        passwordHash,
        clientId,
        customerCompanyId: companyId,
        createdBy: actorId,
        updatedBy: actorId,
        userRoles: { create: [{ roleId, createdBy: actorId }] },
      },
    });
    return { id: user.id, username: user.username, email: user.email };
  }

  async removeContact(companyId: string, userId: string, clientId: string) {
    await this.getOwned(companyId, clientId);
    const user = await this.prisma.user.findFirst({ where: { id: userId, customerCompanyId: companyId } });
    if (!user) throw new NotFoundException('Contact not found');
    await assertUserDeletable(this.prisma, userId, user.name?.trim() || user.username);
    await this.prisma.user.delete({ where: { id: userId } });
    return { message: 'Contact removed' };
  }
}
