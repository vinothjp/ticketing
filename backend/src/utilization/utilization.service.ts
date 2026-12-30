import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { exportWorkbook, type SheetColumn } from '../lib/spreadsheet';
import { AWAITING_SAP_LABEL } from '../tickets/ticket-closers';

export type UtilActor = { id: string; clientId: string; roles: string[] };
export type UtilFilters = {
  from?: string; to?: string; department?: string; managerId?: string; q?: string;
  /** A column key — `tickets`, `crs`, `t:<status label>`, `c:<status label>` — sorted by `dir`; none = by name. */
  sort?: string; dir?: string;
  page?: string; pageSize?: string;
  /** Which work the report counts (client request): `ticket` (default), `cr`, or `all`. */
  kind?: string;
};
export type UtilKind = 'ticket' | 'cr' | 'all';
const kindOf = (k?: string): UtilKind => (k === 'cr' || k === 'all' ? k : 'ticket');

export const NO_DEPARTMENT = 'No department';
/** A ticket / CR finished before the period began is not part of it. */
const TICKET_FINISHED = ['resolved', 'closed', 'rejected', 'duplicate', AWAITING_SAP_LABEL];
const CR_FINISHED = ['completed', 'rejected', 'cancelled', 'canceled'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isAdmin = (a: UtilActor) => a.roles.includes('Admin');
const dayNo = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);

export interface UtilRow {
  userId: string; name: string; employeeId: string | null; department: string; managerId: string | null; managerName: string;
  /** Tickets they are the assigned agent of, open at some point in the period, and how many sit in each current status (by label). */
  tickets: number; ticketCounts: Record<string, number>;
  /** CRs they are the functional or FSD approval agent of, the same way. */
  crs: number; crCounts: Record<string, number>;
}

/**
 * Resource Utilization (client request — reworked to counts only): for each staff
 * member, how many tickets are assigned to them in the period and how many sit in
 * each status, and the same for change requests. No hours, no charts.
 *
 * "In the period" = raised on or before its last day and not finished (a ticket
 * Resolved / Closed / Rejected / Duplicate, a CR at Close or Completed / Rejected /
 * Cancelled) before its first — so a ticket closed in October counts in October,
 * not December. Statuses are read by their current label.
 *
 * Who sees whom follows the Employee Master's manager line: an Admin everyone,
 * anyone else themselves and their immediate reportees.
 */
@Injectable()
export class UtilizationService {
  constructor(private prisma: PrismaService) {}

  private async tz(clientId: string) {
    const c = await this.prisma.client.findUnique({ where: { id: clientId }, select: { timeZone: true } });
    return c?.timeZone || 'Asia/Kolkata';
  }

  private dayOf(d: Date, tz: string) {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); }
    catch { return d.toISOString().slice(0, 10); }
  }

  private range(f: UtilFilters, tz: string) {
    const today = this.dayOf(new Date(), tz);
    const from = f.from && DAY.test(f.from) ? f.from : `${today.slice(0, 8)}01`;
    const to = f.to && DAY.test(f.to) ? f.to : today;
    if (to < from) throw new BadRequestException('To date cannot be before From date');
    if (dayNo(to) - dayNo(from) > 366) throw new BadRequestException('Pick a period of a year or less');
    return { from, to };
  }

  /**
   * Who may open Resource Utilization (client request): an Admin, a Manager, and a
   * client's account manager or a client product's project manager. Other staff don't.
   */
  async mayView(actor: UtilActor): Promise<boolean> {
    if (actor.roles.includes('Admin') || actor.roles.includes('Manager')) return true;
    const [accounts, products] = await Promise.all([
      this.prisma.customerCompany.count({ where: { clientId: actor.clientId, accountManagerId: actor.id } }),
      this.prisma.customerCompanyProduct.count({ where: { productManagerId: actor.id, customerCompany: { clientId: actor.clientId } } }),
    ]);
    return accounts + products > 0;
  }

  async report(actor: UtilActor, f: UtilFilters, opts: { all?: boolean } = {}) {
    if (!(await this.mayView(actor))) {
      throw new ForbiddenException('Resource Utilization is for Admins, managers, account managers and project managers');
    }
    const tz = await this.tz(actor.clientId);
    const { from, to } = this.range(f, tz);
    const kind = kindOf(f.kind);
    const hi = new Date(`${to}T00:00:00Z`); hi.setUTCDate(hi.getUTCDate() + 2);

    // Internal staff only: a customer admin not linked to a client yet also has no
    // customerCompanyId, so customer roles are excluded by name too.
    const staff = await this.prisma.user.findMany({
      where: {
        clientId: actor.clientId, customerCompanyId: null,
        userRoles: { none: { role: { name: { in: ['CustomerAdmin', 'Customer'] } } } },
      },
      select: { id: true, name: true, username: true, employeeId: true, department: true, managerId: true, isActive: true },
    });
    const byId = new Map(staff.map((u) => [u.id, u]));
    const nameOf = (id?: string | null) => { const u = id ? byId.get(id) : null; return u ? u.name?.trim() || u.username : ''; };
    const scope = isAdmin(actor) ? staff : staff.filter((u) => u.id === actor.id || u.managerId === actor.id);

    // The status columns: every status on the tenant's lists, in list order.
    const [ticketOptions, crOptions] = await Promise.all([
      this.prisma.picklistOption.findMany({ where: { clientId: actor.clientId, listKey: 'ticketStatus' }, orderBy: { sortOrder: 'asc' }, select: { value: true, label: true, isActive: true } }),
      this.prisma.changeRequestOption.findMany({ where: { clientId: actor.clientId, listKey: 'status' }, orderBy: { sortOrder: 'asc' }, select: { value: true, label: true, isActive: true } }),
    ]);
    const ticketLabel = new Map(ticketOptions.map((o) => [o.value, o.label]));
    const crLabel = new Map(crOptions.map((o) => [o.value, o.label]));
    const counts = await this.assignedCounts(actor.clientId, scope.map((u) => u.id), { from, to, hi, tz }, kind, ticketLabel, crLabel);
    // A status a record still holds after it left the list keeps a column too.
    const ticketStatuses = [...new Set([...ticketOptions.filter((o) => o.isActive).map((o) => o.label), ...counts.ticketLabelsSeen])];
    const crStatuses = [...new Set([...crOptions.filter((o) => o.isActive).map((o) => o.label), ...counts.crLabelsSeen])];

    const q = f.q?.trim().toLowerCase();
    let rows: UtilRow[] = scope
      .filter((u) => u.isActive || counts.people.has(u.id))
      .filter((u) => !f.department || (u.department?.trim() || NO_DEPARTMENT) === f.department.trim())
      .filter((u) => !f.managerId || u.managerId === f.managerId)
      .filter((u) => !q || [u.name, u.username, u.employeeId].some((x) => x?.toLowerCase().includes(q)))
      .map((u) => {
        const c = counts.people.get(u.id);
        return {
          userId: u.id, name: nameOf(u.id), employeeId: u.employeeId, department: u.department?.trim() || NO_DEPARTMENT,
          managerId: u.managerId, managerName: nameOf(u.managerId),
          tickets: c?.tickets ?? 0, ticketCounts: c?.ticketCounts ?? {},
          crs: c?.crs ?? 0, crCounts: c?.crCounts ?? {},
        };
      });

    // Sorted by the column heading clicked (client request); by name until one is.
    const value = (r: UtilRow): number | null => {
      const s = f.sort ?? '';
      if (s === 'tickets') return r.tickets;
      if (s === 'crs') return r.crs;
      if (s.startsWith('t:')) return r.ticketCounts[s.slice(2)] ?? 0;
      if (s.startsWith('c:')) return r.crCounts[s.slice(2)] ?? 0;
      return null;
    };
    const asc = f.dir === 'asc';
    rows = rows.sort((a, b) => {
      const va = value(a), vb = value(b);
      if (va != null && vb != null && va !== vb) return asc ? va - vb : vb - va;
      return a.name.localeCompare(b.name);
    });

    const departments = [...new Set(scope.map((u) => u.department?.trim()).filter(Boolean) as string[])].sort();
    const managers = [...new Set(scope.map((u) => u.managerId).filter(Boolean) as string[])]
      .map((id) => ({ id, name: nameOf(id) })).sort((a, b) => a.name.localeCompare(b.name));

    const total = rows.length;
    const pageSize = Math.min(100, Math.max(5, Number(f.pageSize) || 5));
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, Number(f.page) || 1));
    return {
      from, to, kind, isAdmin: isAdmin(actor),
      ticketStatuses: kind !== 'cr' ? ticketStatuses : [], crStatuses: kind !== 'ticket' ? crStatuses : [],
      departments, managers,
      items: opts.all ? rows : rows.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize, pages,
    };
  }

  /**
   * Per person: tickets they are the assigned agent of, and CRs they are the
   * functional / FSD approval agent of, that were open at some point in the period,
   * counted by current status label.
   */
  private async assignedCounts(
    clientId: string, userIds: string[], p: { from: string; to: string; hi: Date; tz: string }, kind: UtilKind,
    ticketLabel: Map<string, string>, crLabel: Map<string, string>,
  ) {
    type Counts = { tickets: number; ticketCounts: Record<string, number>; crs: number; crCounts: Record<string, number> };
    const people = new Map<string, Counts>();
    const ticketLabelsSeen = new Set<string>();
    const crLabelsSeen = new Set<string>();
    const slot = (id: string) => { let v = people.get(id); if (!v) { v = { tickets: 0, ticketCounts: {}, crs: 0, crCounts: {} }; people.set(id, v); } return v; };
    if (!userIds.length) return { people, ticketLabelsSeen, crLabelsSeen };
    const ids = new Set(userIds);
    const day = (d: Date) => this.dayOf(d, p.tz);
    if (kind !== 'cr') {
      const tickets = await this.prisma.ticket.findMany({
        where: { clientId, createdAt: { lt: p.hi }, technicians: { some: { userId: { in: userIds } } } },
        select: { ticketStatus: true, statusChangedAt: true, createdAt: true, technicians: { select: { userId: true } } },
      });
      for (const t of tickets) {
        if (day(t.createdAt) > p.to) continue;
        const label = ticketLabel.get(t.ticketStatus) ?? t.ticketStatus;
        if (TICKET_FINISHED.includes(label.trim().toLowerCase()) && day(t.statusChangedAt ?? t.createdAt) < p.from) continue;
        for (const { userId } of t.technicians) {
          if (!ids.has(userId)) continue;
          const v = slot(userId); v.tickets++; v.ticketCounts[label] = (v.ticketCounts[label] ?? 0) + 1;
          ticketLabelsSeen.add(label);
        }
      }
    }
    if (kind !== 'ticket') {
      const crs = await this.prisma.changeRequest.findMany({
        where: { clientId, createdAt: { lt: p.hi }, OR: [{ functionalAgentUserId: { in: userIds } }, { fsdAgentUserId: { in: userIds } }] },
        select: { status: true, stage: true, createdAt: true, updatedAt: true, functionalAgentUserId: true, fsdAgentUserId: true },
      });
      for (const c of crs) {
        if (day(c.createdAt) > p.to) continue;
        const label = crLabel.get(c.status) ?? c.status;
        const finished = c.stage === 'Close' || CR_FINISHED.includes(label.trim().toLowerCase());
        if (finished && day(c.updatedAt) < p.from) continue;
        for (const userId of new Set([c.functionalAgentUserId, c.fsdAgentUserId])) {
          if (!userId || !ids.has(userId)) continue;
          const v = slot(userId); v.crs++; v.crCounts[label] = (v.crCounts[label] ?? 0) + 1;
          crLabelsSeen.add(label);
        }
      }
    }
    return { people, ticketLabelsSeen, crLabelsSeen };
  }

  /** The grid as a sheet: every matching person, the screen's columns and order. */
  async exportBook(actor: UtilActor, f: UtilFilters) {
    const rep = await this.report(actor, f, { all: true });
    const cols: SheetColumn<UtilRow>[] = [
      { header: 'Employee ID', value: (r) => r.employeeId ?? '', width: 14 },
      { header: 'Employee', value: (r) => r.name, width: 24 },
      { header: 'Department', value: (r) => r.department, width: 18 },
      { header: 'Manager', value: (r) => r.managerName, width: 22 },
      ...(rep.kind !== 'cr' ? [
        { header: 'Total tickets', value: (r: UtilRow) => r.tickets, width: 12 },
        ...rep.ticketStatuses.map((s) => ({ header: `Tickets · ${s}`, value: (r: UtilRow) => r.ticketCounts[s] ?? 0, width: Math.min(30, Math.max(12, s.length + 10)) })),
      ] : []),
      ...(rep.kind !== 'ticket' ? [
        { header: 'Total CRs', value: (r: UtilRow) => r.crs, width: 10 },
        ...rep.crStatuses.map((s) => ({ header: `CRs · ${s}`, value: (r: UtilRow) => r.crCounts[s] ?? 0, width: Math.min(30, Math.max(12, s.length + 7)) })),
      ] : []),
    ];
    const book = exportWorkbook([{ name: 'Resource Utilization', columns: cols, rows: rep.items as UtilRow[] }]);
    return { book, from: rep.from, to: rep.to, kind: rep.kind };
  }
}
