import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { withImpliedRoles } from '../auth/implied-roles';
import { staffMatcher } from '../lib/staff-lookup';
import { sspClientMatcher } from '../lib/ssp-client-match';
import {
  asDate, asText, errorText, exportSheet, importTemplate, readSheet, rowReader, tenantDateFormat,
  type ImportResult,
} from '../lib/spreadsheet';
import { SSP_TICKET_COLUMNS, SSP_TICKET_INSTRUCTIONS } from './ssp-ticket-sheet';

export type SspViewer = { id: string; roles: string[]; customerCompanyId?: string | null };

/** The list screen's query — every filter is applied here, since there are tens of thousands. */
export interface SspTicketQuery {
  q?: string;
  from?: string;
  to?: string;
  view?: string;
  customer?: string;
  product?: string;
  employee?: string;
  /** Closed or Rejected — the two finished statuses SSP's tickets come in with. */
  status?: string;
  sort?: string;
  page?: string;
  pageSize?: string;
}

/** The SSP report runs to ~49,000 rows (one per ticket and module). */
const MAX_SSP_ROWS = 100_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
/**
 * The finished statuses this screen holds (client request: Rejected joined
 * Closed). Stored as written here, whatever the sheet's case.
 */
export const SSP_STATUSES = ['Closed', 'Rejected'] as const;
const sspStatus = (text: string) => SSP_STATUSES.find((s) => s.toLowerCase() === text.trim().toLowerCase()) ?? null;

const LIST_SELECT = {
  id: true, ticketNumber: true, ticketDate: true, committedDate: true, status: true,
  customerName: true, customerCompanyId: true, employeeName: true, employeeUserId: true,
  productName: true, moduleNames: true, description: true,
} satisfies Prisma.SspTicketSelect;

@Injectable()
export class SspTicketsService {
  private readonly logger = new Logger(SspTicketsService.name);

  constructor(private prisma: PrismaService) {}

  /**
   * Who sees what (client decision): every internal staff member sees every SSP
   * ticket; a client's company admin sees their own company's; a client's
   * employee sees none.
   */
  private scope(clientId: string, viewer: SspViewer): Prisma.SspTicketWhereInput {
    const roles = withImpliedRoles(viewer.roles);
    if (roles.includes('CustomerAdmin') && viewer.customerCompanyId) {
      return { clientId, customerCompanyId: viewer.customerCompanyId };
    }
    const staff = !viewer.customerCompanyId && ['Admin', 'Viewer'].some((r) => roles.includes(r));
    if (!staff) throw new ForbiddenException('SSP closed tickets are not available to you');
    return { clientId };
  }

  /** Everything but the view tab — the tabs' counts are taken over this. */
  private filtered(clientId: string, viewer: SspViewer, query: SspTicketQuery): Prisma.SspTicketWhereInput {
    const and: Prisma.SspTicketWhereInput[] = [this.scope(clientId, viewer)];
    const like = (v: string): Prisma.StringFilter => ({ contains: v, mode: 'insensitive' });
    const q = query.q?.trim();
    if (q) {
      and.push({ OR: [
        { ticketNumber: like(q) }, { description: like(q) }, { customerName: like(q) }, { employeeName: like(q) },
      ] });
    }
    const range: Prisma.DateTimeFilter = {};
    if (query.from && ISO_DAY.test(query.from)) range.gte = day(query.from);
    if (query.to && ISO_DAY.test(query.to)) range.lte = day(query.to);
    if (range.gte || range.lte) and.push({ ticketDate: range });
    if (query.customer) and.push({ customerName: query.customer });
    if (query.product) and.push({ productName: query.product });
    if (query.employee) and.push({ employeeName: query.employee });
    const status = query.status ? sspStatus(query.status) : null;
    if (status) and.push({ status });
    return { AND: and };
  }

  private order(sort?: string): Prisma.SspTicketOrderByWithRelationInput[] {
    const dir = sort === 'oldest' ? 'asc' : 'desc';
    return [{ ticketDate: dir }, { ticketNumber: dir }];
  }

  async list(clientId: string, viewer: SspViewer, query: SspTicketQuery) {
    const base = this.filtered(clientId, viewer, query);
    const mine: Prisma.SspTicketWhereInput = { AND: [base, { employeeUserId: viewer.id }] };
    const where = query.view === 'mine' ? mine : base;
    const pageSize = Math.min(Math.max(Number(query.pageSize) || 50, 1), 200);
    const page = Math.max(Number(query.page) || 1, 1);
    const [rows, all, mineCount] = await Promise.all([
      this.prisma.sspTicket.findMany({
        where, orderBy: this.order(query.sort), skip: (page - 1) * pageSize, take: pageSize, select: LIST_SELECT,
      }),
      this.prisma.sspTicket.count({ where: base }),
      this.prisma.sspTicket.count({ where: mine }),
    ]);
    return { rows, page, pageSize, total: query.view === 'mine' ? mineCount : all, counts: { all, mine: mineCount } };
  }

  /** The filter dropdowns' choices and the month list, over what this viewer may see. */
  async facets(clientId: string, viewer: SspViewer) {
    const where = this.scope(clientId, viewer);
    const distinct = async (field: 'customerName' | 'productName' | 'employeeName') =>
      (await this.prisma.sspTicket.findMany({ where, distinct: [field], select: { [field]: true } }))
        .map((r) => (r as Record<string, string | null>)[field])
        .filter((v): v is string => !!v)
        .sort((a, b) => a.localeCompare(b));
    const company = where.customerCompanyId as string | undefined;
    const [customers, products, employees, months, total] = await Promise.all([
      distinct('customerName'),
      distinct('productName'),
      distinct('employeeName'),
      this.prisma.$queryRaw<{ m: string }[]>`
        SELECT DISTINCT to_char("ticketDate", 'YYYY-MM') AS m FROM "SspTicket"
        WHERE "clientId" = ${clientId} ${company ? Prisma.sql`AND "customerCompanyId" = ${company}` : Prisma.empty}
        ORDER BY m DESC`,
      this.prisma.sspTicket.count({ where }),
    ]);
    return { customers, products, employees, months: months.map((r) => r.m), total };
  }

  async findOne(clientId: string, viewer: SspViewer, id: string) {
    const row = await this.prisma.sspTicket.findFirst({
      where: { AND: [this.scope(clientId, viewer), { id }] },
      select: { ...LIST_SELECT, createdAt: true, updatedAt: true },
    });
    if (!row) throw new NotFoundException('SSP ticket not found');
    return row;
  }

  async exportSheet(clientId: string, viewer: SspViewer, query: SspTicketQuery) {
    const base = this.filtered(clientId, viewer, query);
    const where = query.view === 'mine' ? { AND: [base, { employeeUserId: viewer.id }] } : base;
    const rows = await this.prisma.sspTicket.findMany({ where, orderBy: this.order(query.sort), select: LIST_SELECT });
    return exportSheet('SSP closed tickets', SSP_TICKET_COLUMNS, rows, await tenantDateFormat(this.prisma, clientId));
  }

  importTemplate() {
    return importTemplate('SSP closed tickets', SSP_TICKET_COLUMNS, SSP_TICKET_INSTRUCTIONS);
  }

  /**
   * Loads SSP's closed-ticket report. Rows sharing a Ticket No and Ticket Date are
   * one ticket (SSP repeats it per module). A ticket already here is updated, not
   * added again, and its client and employee are matched afresh each time — so
   * importing the report again after the clients or consultants were added links
   * them. Nothing else in the app reads this table, so no notice is sent.
   */
  async importSheet(clientId: string, file?: Express.Multer.File): Promise<ImportResult> {
    const started = Date.now();
    const records = readSheet(file, undefined, MAX_SSP_ROWS);
    const parsedIn = Date.now() - started;
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [], notes: [] };
    const [cCustomer, cNumber, cDate, cCommitted, cStatus, cEmployee, cProduct, cModule, cDescription] = SSP_TICKET_COLUMNS;

    type Parsed = {
      row: number; customerName: string; ticketNumber: string; ticketDate: string; committedDate: string | null;
      status: string; employeeName: string | null; productName: string | null; moduleNames: string[]; description: string;
    };
    const tickets = new Map<string, Parsed>();

    records.forEach((record, i) => {
      const row = i + 2; // the header is sheet line 1
      const read = rowReader(record);
      const text = (c: typeof cCustomer) => asText(read(c)).replace(/\s+$/g, '');
      if (SSP_TICKET_COLUMNS.every((c) => !asText(read(c)))) return; // a blank row
      try {
        const ticketNumber = text(cNumber);
        const customerName = text(cCustomer).trim();
        const statusText = text(cStatus);
        if (!ticketNumber) throw new BadRequestException('Ticket No is required');
        if (!customerName) throw new BadRequestException('Customer is required');
        const status = sspStatus(statusText);
        if (!status) {
          throw new BadRequestException(`Only closed or rejected tickets belong here — status is "${statusText || 'blank'}"`);
        }
        const ticketDate = asDate(read(cDate), 'Ticket Date');
        if (!ticketDate) throw new BadRequestException('Ticket Date is required');
        const committedDate = asDate(read(cCommitted), 'Committed Date');
        const modules = text(cModule).split(',').map((m) => m.trim()).filter(Boolean);

        const key = `${ticketNumber.toLowerCase()}|${ticketDate}`;
        const seen = tickets.get(key);
        if (seen) {
          for (const m of modules) if (!seen.moduleNames.includes(m)) seen.moduleNames.push(m);
          return;
        }
        tickets.set(key, {
          row, customerName, ticketNumber, ticketDate, committedDate, status,
          employeeName: text(cEmployee).trim() || null,
          productName: text(cProduct).trim() || null,
          moduleNames: modules,
          description: asText(read(cDescription)),
        });
      } catch (e) {
        result.skipped++;
        result.errors.push({ row, message: errorText(e) });
      }
    });

    // Clients: SSP's company code on the ticket number when the names agree,
    // else the name (`sspClientMatcher`) — never the code alone.
    const matchClient = await sspClientMatcher(this.prisma, clientId);
    const unmatchedClients = new Map<string, { row: number; problem: string }>();
    const clientFor = (t: Parsed) => {
      const m = matchClient(t.ticketNumber, t.customerName);
      if ('id' in m) return m.id;
      if (!unmatchedClients.has(t.customerName)) unmatchedClients.set(t.customerName, { row: t.row, problem: m.problem });
      return null;
    };

    const staff = await staffMatcher(this.prisma, clientId);
    const unmatchedStaff = new Set<string>();
    const employeeFor = (name: string | null) => {
      if (!name) return null;
      const m = staff(name);
      if (!m.id) unmatchedStaff.add(name);
      return m.id ?? null;
    };

    const existing = await this.prisma.sspTicket.findMany({ where: { clientId } });
    const have = new Map(existing.map((e) => [`${e.ticketNumber.toLowerCase()}|${isoOf(e.ticketDate)}`, e]));

    const creates: Prisma.SspTicketCreateManyInput[] = [];
    const updates: { id: string; data: Prisma.SspTicketUpdateInput }[] = [];
    for (const [key, t] of tickets) {
      const data = {
        customerName: t.customerName,
        customerCompanyId: clientFor(t),
        employeeName: t.employeeName,
        employeeUserId: employeeFor(t.employeeName),
        productName: t.productName,
        moduleNames: t.moduleNames,
        description: t.description,
        committedDate: t.committedDate ? day(t.committedDate) : null,
        status: t.status,
      };
      const old = have.get(key);
      if (!old) {
        creates.push({ clientId, ticketNumber: t.ticketNumber, ticketDate: day(t.ticketDate), ...data });
        continue;
      }
      result.updated++;
      const changed =
        old.customerName !== data.customerName || old.customerCompanyId !== data.customerCompanyId
        || old.employeeName !== data.employeeName || old.employeeUserId !== data.employeeUserId
        || old.productName !== data.productName || old.description !== data.description
        || old.moduleNames.join('\n') !== data.moduleNames.join('\n')
        || isoOf(old.committedDate) !== t.committedDate || old.status !== data.status;
      if (changed) updates.push({ id: old.id, data });
    }

    const matchedIn = Date.now() - started;
    for (let i = 0; i < creates.length; i += 1000) {
      result.created += (await this.prisma.sspTicket.createMany({ data: creates.slice(i, i + 1000), skipDuplicates: true })).count;
    }
    for (let i = 0; i < updates.length; i += 200) {
      await this.prisma.$transaction(
        updates.slice(i, i + 200).map((u) => this.prisma.sspTicket.update({ where: { id: u.id }, data: u.data })),
      );
    }

    this.logger.log(
      `SSP import: ${records.length} rows → ${tickets.size} tickets (${result.created} added, ${updates.length} changed, ${result.skipped} refused); `
      + `read ${parsedIn} ms, matched ${matchedIn - parsedIn} ms, written ${Date.now() - started - matchedIn} ms`,
    );
    for (const { row, problem } of unmatchedClients.values()) {
      result.notes!.push({ row, message: `Not linked to a client: ${problem}. Saved with SSP's name; its customer admin won't see these tickets until it is linked — import again once fixed.` });
    }
    if (unmatchedStaff.size) {
      const names = [...unmatchedStaff].sort();
      result.notes!.push({
        message: `${names.length} SSP employee name(s) match no active staff user yet — saved with SSP's name, so they don't show under Assigned tickets until matched: ${names.slice(0, 15).join(', ')}${names.length > 15 ? `, +${names.length - 15} more` : ''}.`,
      });
    }
    return result;
  }
}
