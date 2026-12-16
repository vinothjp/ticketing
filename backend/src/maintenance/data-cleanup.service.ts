import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { rm, unlink } from 'fs/promises';
import { join, resolve, sep } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { BackupService } from './backup.service';
import { CLEANUP_DEFS, CLEANUP_KEYS, type CleanupKey } from './data-cleanup';

@Injectable()
export class DataCleanupService {
  private readonly logger = new Logger(DataCleanupService.name);

  constructor(private prisma: PrismaService, private backups: BackupService) {}

  organizations() {
    return this.prisma.client.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } });
  }

  async summary(clientId: string) {
    await this.organization(clientId);
    const counts = await this.counts(clientId);
    return CLEANUP_KEYS.map((key) => ({ key, ...CLEANUP_DEFS[key], count: counts[key] }));
  }

  private async organization(clientId: string) {
    const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { id: true, name: true } });
    if (!org) throw new NotFoundException('Organization not found');
    return org;
  }

  /** Users the USERS item removes: everyone of this organization but its Admins. */
  private removableUsers(clientId: string): Prisma.UserWhereInput {
    return { clientId, userRoles: { none: { role: { name: { in: ['Admin', 'SuperAdmin'] } } } } };
  }

  private async counts(clientId: string): Promise<Record<CleanupKey, number>> {
    const p = this.prisma;
    const where = { where: { clientId } };
    const [tickets, sspTickets, projects, changes, trs, kb, bugs, visits, timesheets, notifications, communications, albums, assets, clients, users] =
      await Promise.all([
        p.ticket.count(where),
        p.sspTicket.count(where),
        p.project.count(where),
        p.changeRequest.count(where),
        p.transportRequest.count(where),
        p.kbArticle.count(where),
        p.bugReport.count(where),
        p.clientVisit.count(where),
        p.projectTimesheet.count({ where: { project: { clientId } } }),
        p.notification.count(where),
        p.communication.count(where),
        p.galleryAlbum.count(where),
        p.asset.count(where),
        p.customerCompany.count(where),
        p.user.count({ where: this.removableUsers(clientId) }),
      ]);
    return {
      TICKETS: tickets,
      SSP_TICKETS: sspTickets,
      PROJECTS: projects,
      CHANGE_REQUESTS: changes,
      TR_REVIEW: trs,
      KNOWLEDGE_BASE: kb,
      BUG_REPORTS: bugs,
      VISITS_TIMESHEETS: visits + timesheets,
      NOTIFICATIONS: notifications,
      COMMUNICATIONS_GALLERY: communications + albums,
      ASSETS: assets,
      CLIENTS: clients,
      USERS: users,
    };
  }

  async run(
    clientId: string,
    actorId: string,
    dto: { items: CleanupKey[]; confirmations: Record<string, string>; password: string },
  ) {
    const org = await this.organization(clientId);
    const items = new Set(dto.items);
    if (!items.size) throw new BadRequestException('Choose at least one item to clear');

    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { passwordHash: true, username: true } });
    // A 400, not a 401: the screen signs the user out on any 401.
    if (!actor || !(await bcrypt.compare(dto.password, actor.passwordHash))) {
      throw new BadRequestException('Your password is not correct');
    }
    // Every item is confirmed by its own phrase — one blanket yes is not enough.
    for (const key of items) {
      if ((dto.confirmations?.[key] ?? '').trim() !== CLEANUP_DEFS[key].phrase) {
        throw new BadRequestException(`${CLEANUP_DEFS[key].label} is not confirmed — type "${CLEANUP_DEFS[key].phrase}"`);
      }
    }
    const before = await this.counts(clientId);
    for (const key of items) {
      const missing = CLEANUP_DEFS[key].requires.filter((r) => !items.has(r) && before[r] > 0);
      if (missing.length) {
        throw new BadRequestException(
          `${CLEANUP_DEFS[key].label} can only be cleared together with: ${missing.map((m) => CLEANUP_DEFS[m].label).join(', ')}`,
        );
      }
    }

    // A backup first; if it fails nothing is deleted.
    const backup = await this.backups.create('before-cleanup');

    const files: string[] = [];
    const folders: string[] = [];
    await this.prisma.$transaction(
      async (tx) => {
        for (const key of CLEANUP_KEYS) {
          if (items.has(key)) await this.clear(tx, key, clientId, files, folders);
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    await this.removeFiles(files, folders);

    this.logger.warn(
      `Data cleanup of "${org.name}" by ${actor.username}: ${[...items].map((k) => `${k}=${before[k]}`).join(', ')}; backup ${backup.name}`,
    );
    return { backup: backup.name, removed: [...items].map((key) => ({ key, label: CLEANUP_DEFS[key].label, count: before[key] })) };
  }

  private async clear(
    tx: Prisma.TransactionClient,
    key: CleanupKey,
    clientId: string,
    files: string[],
    folders: string[],
  ) {
    const push = (rows: { filePath: string | null }[]) => {
      for (const r of rows) if (r.filePath) files.push(r.filePath);
    };
    switch (key) {
      case 'TICKETS': {
        push(await tx.ticketAttachment.findMany({ where: { ticket: { clientId } }, select: { filePath: true } }));
        push(await tx.messageAttachment.findMany({ where: { message: { ticket: { clientId } } }, select: { filePath: true } }));
        const comments = await tx.ticketComment.findMany({ where: { ticket: { clientId } }, select: { attachments: true } });
        for (const c of comments) push((c.attachments as { filePath: string }[] | null) ?? []);
        await tx.notification.deleteMany({ where: { clientId, ticketId: { not: null } } });
        await tx.clientVisit.updateMany({ where: { clientId, ticketId: { not: null } }, data: { ticketId: null } });
        await tx.changeRequest.updateMany({ where: { clientId, ticketId: { not: null } }, data: { ticketId: null } });
        await tx.ticket.deleteMany({ where: { clientId } });
        // The hours those tickets used up.
        await tx.supportHoursLedger.deleteMany({ where: { clientId } });
        await tx.customerCompany.updateMany({ where: { clientId }, data: { contractAlertSentAt: null } });
        await tx.customerCompanyProduct.updateMany({ where: { customerCompany: { clientId } }, data: { hoursAlertSentAt: null } });
        await tx.client.update({ where: { id: clientId }, data: { ticketSequence: 0 } });
        return;
      }
      case 'SSP_TICKETS':
        await tx.sspTicket.deleteMany({ where: { clientId } });
        return;
      case 'PROJECTS':
        push(await tx.projectAttachment.findMany({ where: { project: { clientId } }, select: { filePath: true } }));
        push(await tx.projectDocument.findMany({ where: { project: { clientId } }, select: { filePath: true } }));
        await tx.announcementSuggestion.deleteMany({ where: { clientId, projectId: { not: null } } });
        await tx.project.deleteMany({ where: { clientId } });
        await tx.client.update({ where: { id: clientId }, data: { projectSequence: 0 } });
        return;
      case 'CHANGE_REQUESTS':
        push(await tx.changeRequestAttachment.findMany({ where: { changeRequest: { clientId } }, select: { filePath: true } }));
        await tx.changeRequest.deleteMany({ where: { clientId } });
        await tx.client.update({ where: { id: clientId }, data: { crSequence: 0 } });
        return;
      case 'TR_REVIEW':
        // Status history goes with each TR (cascade).
        await tx.transportRequest.deleteMany({ where: { clientId } });
        return;
      case 'KNOWLEDGE_BASE':
        push(await tx.kbAttachment.findMany({ where: { article: { clientId } }, select: { filePath: true } }));
        await tx.kbArticle.deleteMany({ where: { clientId } });
        await tx.client.update({ where: { id: clientId }, data: { kbSequence: 0 } });
        return;
      case 'BUG_REPORTS': {
        // Screenshots on the reports and on their comments; comments and history cascade.
        const shots = (v: unknown) => ((v as { filePath: string }[] | null) ?? []).map((a) => ({ filePath: a.filePath }));
        for (const b of await tx.bugReport.findMany({ where: { clientId }, select: { attachments: true } })) push(shots(b.attachments));
        for (const c of await tx.bugComment.findMany({ where: { bug: { clientId } }, select: { attachments: true } })) push(shots(c.attachments));
        await tx.bugReport.deleteMany({ where: { clientId } });
        await tx.client.update({ where: { id: clientId }, data: { bugSequence: 0 } });
        return;
      }
      case 'VISITS_TIMESHEETS':
        await tx.clientVisit.deleteMany({ where: { clientId } });
        await tx.projectTimesheet.deleteMany({ where: { project: { clientId } } });
        await tx.customerCompany.updateMany({ where: { clientId }, data: { contractHoursUsed: 0, contractVisitsUsed: 0 } });
        await tx.customerCompanyProduct.updateMany({ where: { customerCompany: { clientId } }, data: { hoursUsed: 0, visitsUsed: 0 } });
        await tx.client.update({ where: { id: clientId }, data: { clientVisitSequence: 0 } });
        return;
      case 'NOTIFICATIONS':
        await tx.notification.deleteMany({ where: { clientId } });
        return;
      case 'COMMUNICATIONS_GALLERY': {
        const albums = await tx.galleryAlbum.findMany({ where: { clientId }, select: { id: true } });
        folders.push(...albums.map((a) => `/uploads/gallery/${a.id}`));
        await tx.announcementSuggestion.deleteMany({ where: { clientId } });
        await tx.communication.deleteMany({ where: { clientId } });
        await tx.galleryAlbum.deleteMany({ where: { clientId } });
        return;
      }
      case 'ASSETS':
        await tx.asset.deleteMany({ where: { clientId } });
        return;
      case 'CLIENTS': {
        const companies = await tx.customerCompany.findMany({
          where: { clientId },
          select: { logoUrl: true, contractPoFileUrl: true, products: { select: { poFileUrl: true } } },
        });
        for (const c of companies) {
          push([{ filePath: c.logoUrl }, { filePath: c.contractPoFileUrl }]);
          push(c.products.map((p) => ({ filePath: p.poFileUrl })));
        }
        // Contact logins go first: deleting the company would only unlink them,
        // leaving a client's people looking like internal staff.
        await this.removeUsers(tx, clientId, { clientId, customerCompanyId: { not: null } });
        await tx.supportHoursLedger.deleteMany({ where: { clientId } });
        // SSP tickets keep the client's name; only the (plain-id) link goes.
        await tx.sspTicket.updateMany({ where: { clientId, customerCompanyId: { not: null } }, data: { customerCompanyId: null } });
        await tx.customerCompany.deleteMany({ where: { clientId } });
        await tx.client.update({ where: { id: clientId }, data: { companySequence: 0 } });
        return;
      }
      case 'USERS':
        await this.removeUsers(tx, clientId, this.removableUsers(clientId));
        return;
    }
  }

  /** Deletes users, first clearing the user ids that no foreign key would clear. */
  private async removeUsers(tx: Prisma.TransactionClient, clientId: string, where: Prisma.UserWhereInput) {
    const ids = (await tx.user.findMany({ where, select: { id: true } })).map((u) => u.id);
    if (!ids.length) return;
    const userId = { in: ids };
    await tx.customerConsultant.deleteMany({ where: { userId } });
    await tx.sspTicket.updateMany({ where: { employeeUserId: userId }, data: { employeeUserId: null } });
    await tx.customerTechConsultant.deleteMany({ where: { userId } });
    await tx.productTechConsultant.deleteMany({ where: { userId } });
    for (const field of ['technicalLeadB1Id', 'technicalLeadS4PrivateId', 'technicalLeadS4PublicId', 'technicalLeadS4OnPremId', 'developerUserId'] as const) {
      await tx.client.updateMany({ where: { id: clientId, [field]: userId }, data: { [field]: null } });
    }
    await tx.user.deleteMany({ where: { id: userId } });
  }

  /** Best effort, after the rows are gone — and never outside the uploads folder. */
  private async removeFiles(files: string[], folders: string[]) {
    const root = resolve(process.cwd(), 'uploads');
    const inside = (served: string) => {
      if (!served.startsWith('/uploads/')) return null;
      const full = resolve(join(process.cwd(), served));
      return full.startsWith(root + sep) ? full : null;
    };
    for (const f of files) {
      const full = inside(f);
      if (full) await unlink(full).catch(() => undefined);
    }
    for (const f of folders) {
      const full = inside(f);
      if (full) await rm(full, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
