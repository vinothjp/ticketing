import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from '../mail/mailer.service';
import { portalLink, renderLetter } from '../lib/letter-email';
import { BugNotifyService } from './bug-notify.service';
import { BUG_STATUS_LABEL } from './bug-status';
import type { BugCommentDto, BugStatusDto, CreateBugReportDto, ReopenBugDto } from './dto/bug-report.dto';

export type BugActor = { id: string; username: string; clientId: string; roles: string[] };

/** Where screenshots and comment files are stored, and the path they are served at. */
export const BUG_UPLOADS = join(process.cwd(), 'uploads/bugs');
const served = (filename: string) => `/uploads/bugs/${filename}`;

type StoredFile = { fileName: string; filePath: string };

const isAdmin = (a: BugActor) => a.roles.includes('Admin');
const DAY_MS = 24 * 60 * 60 * 1000;
// The Organization screen's ticket defaults — the same three settings govern bugs.
const DEFAULT_REOPEN_WINDOW_DAYS = 30;
const DEFAULT_MAX_REOPENS = 3;
const DEFAULT_AUTO_CLOSE_DAYS = 3;

const LIST_SELECT = {
  id: true, bugNumber: true, subject: true, description: true, screen: true, severity: true, status: true,
  reportedById: true, reportedByName: true, reopenedCount: true, statusChangedAt: true, createdAt: true, updatedAt: true,
} satisfies Prisma.BugReportSelect;

/**
 * Ticketing Bug Reporting (client request): internal staff report bugs they
 * find in this application to the Organization screen's developer. Staff only —
 * the controller's `StaffGuard` keeps every customer out.
 *
 *  - A reporter sees their own bugs; the developer and Admins see every one.
 *  - The developer and Admins move a bug Open / In Progress / Fixed.
 *  - The reporter or an Admin closes a Fixed bug, or reopens a Fixed / Closed
 *    one with a reason (back to Open).
 *  - Reopen and close follow the ticket rules on the Organization screen
 *    (client request), counted from the fix: the reopen window
 *    (`ticketReopenWindowDays`), the reopen cap (`ticketMaxReopens`, 0 = never)
 *    and auto-close (`ticketAutoCloseDays` — a Fixed bug nobody closes closes
 *    itself, `BugAutoCloseService`).
 *
 * Every notice is an Email Configuration event (`BugNotifyService`).
 */
@Injectable()
export class BugReportsService {
  private readonly logger = new Logger(BugReportsService.name);

  constructor(private prisma: PrismaService, private notify: BugNotifyService, private mailer: MailerService) {}

  // ---- who may do what ------------------------------------------------------------

  private async developerId(clientId: string) {
    const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { developerUserId: true } });
    return org?.developerUserId ?? null;
  }

  private async actorName(actor: BugActor) {
    const u = await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true, username: true } });
    return u?.name?.trim() || u?.username || actor.username;
  }

  /** Every flag the screens need about this viewer. */
  async access(actor: BugActor) {
    const devId = await this.developerId(actor.clientId);
    const developer = devId
      ? await this.prisma.user.findFirst({ where: { id: devId, clientId: actor.clientId }, select: { id: true, name: true, username: true, isActive: true } })
      : null;
    const isDeveloper = !!devId && devId === actor.id;
    return {
      isAdmin: isAdmin(actor),
      isDeveloper,
      seesAll: isAdmin(actor) || isDeveloper,
      developer: developer ? { id: developer.id, name: developer.name?.trim() || developer.username, isActive: developer.isActive } : null,
    };
  }

  private async load(id: string, actor: BugActor) {
    const bug = await this.prisma.bugReport.findFirst({ where: { id, clientId: actor.clientId } });
    if (!bug) throw new NotFoundException('Bug report not found');
    const acc = await this.access(actor);
    // Someone else's bug reads as not found, not forbidden.
    if (!acc.seesAll && bug.reportedById !== actor.id) throw new NotFoundException('Bug report not found');
    return { bug, acc };
  }

  /** The Organization screen's reopen / close settings, and where this bug's fix sits in them. */
  private async rules(clientId: string, bug: { fixedAt: Date | null; reopenedCount: number }) {
    const org = await this.prisma.client.findUnique({
      where: { id: clientId }, select: { ticketReopenWindowDays: true, ticketMaxReopens: true, ticketAutoCloseDays: true },
    });
    const windowDays = org?.ticketReopenWindowDays ?? DEFAULT_REOPEN_WINDOW_DAYS;
    const maxReopens = org?.ticketMaxReopens ?? DEFAULT_MAX_REOPENS;
    const autoCloseDays = org?.ticketAutoCloseDays ?? DEFAULT_AUTO_CLOSE_DAYS;
    const reopenDeadline = bug.fixedAt ? new Date(bug.fixedAt.getTime() + windowDays * DAY_MS) : null;
    return {
      windowDays, maxReopens, autoCloseDays,
      reopenDeadline,
      windowOpen: !reopenDeadline || Date.now() <= reopenDeadline.getTime(),
      limitReached: bug.reopenedCount >= maxReopens,
      autoCloseAt: bug.fixedAt ? new Date(bug.fixedAt.getTime() + autoCloseDays * DAY_MS) : null,
    };
  }

  private permissions(
    bug: { status: string; reportedById: string }, acc: { isAdmin: boolean; isDeveloper: boolean }, actorId: string,
    rules: { windowOpen: boolean; limitReached: boolean },
  ) {
    const reporterSide = acc.isAdmin || bug.reportedById === actorId;
    const reopenable = bug.status === 'FIXED' || bug.status === 'CLOSED';
    return {
      mayChangeStatus: (acc.isAdmin || acc.isDeveloper) && bug.status !== 'CLOSED',
      mayClose: reporterSide && bug.status === 'FIXED',
      // Inside the window and under the cap — else a new bug is reported (as a new ticket is raised).
      mayReopen: reporterSide && reopenable && rules.windowOpen && !rules.limitReached,
      reopenBlocked: reporterSide && reopenable && (!rules.windowOpen || rules.limitReached),
    };
  }

  private log(bugId: string, type: string, summary: string, actor: BugActor, actorName: string, meta?: Prisma.InputJsonValue) {
    return this.prisma.bugActivity
      .create({ data: { bugId, type, summary, actorId: actor.id, actorName, meta } })
      .catch((err) => this.logger.error(`Could not log ${type} on ${bugId}`, err instanceof Error ? err.stack : String(err)));
  }

  private async dropFiles(files: Express.Multer.File[]) {
    await Promise.all(files.map((f) => unlink(f.path).catch(() => undefined)));
  }

  // ---- reads ------------------------------------------------------------------------

  async list(actor: BugActor) {
    const acc = await this.access(actor);
    return this.prisma.bugReport.findMany({
      where: { clientId: actor.clientId, ...(acc.seesAll ? {} : { reportedById: actor.id }) },
      select: LIST_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string, actor: BugActor) {
    const { bug, acc } = await this.load(id, actor);
    const [comments, activities] = await Promise.all([
      this.prisma.bugComment.findMany({ where: { bugId: id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.bugActivity.findMany({ where: { bugId: id }, orderBy: { createdAt: 'desc' } }),
    ]);
    const rules = await this.rules(actor.clientId, bug);
    return {
      ...bug,
      comments,
      activities,
      developer: acc.developer,
      reopenDeadline: rules.reopenDeadline,
      maxReopens: rules.maxReopens,
      limitReached: rules.limitReached,
      windowOpen: rules.windowOpen,
      // Only a Fixed bug is waiting to close itself.
      autoCloseAt: bug.status === 'FIXED' ? rules.autoCloseAt : null,
      closedAutomatically: bug.status === 'CLOSED' && !bug.closedById,
      ...this.permissions(bug, acc, actor.id, rules),
    };
  }

  // ---- writes -----------------------------------------------------------------------

  async create(actor: BugActor, dto: CreateBugReportDto, files: Express.Multer.File[]) {
    const subject = dto.subject?.trim();
    const description = dto.description?.trim();
    const screen = dto.screen?.trim();
    if (!subject || !description || !screen) {
      await this.dropFiles(files);
      throw new BadRequestException('Subject, description and screen are required');
    }
    const name = await this.actorName(actor);
    const attachments: StoredFile[] = files.map((f) => ({ fileName: f.originalname, filePath: served(f.filename) }));
    const bug = await this.prisma.$transaction(async (tx) => {
      const org = await tx.client.update({
        where: { id: actor.clientId }, data: { bugSequence: { increment: 1 } }, select: { bugSequence: true },
      });
      return tx.bugReport.create({
        data: {
          clientId: actor.clientId,
          bugNumber: `BUG-${String(org.bugSequence).padStart(6, '0')}`,
          subject, description, screen, severity: dto.severity,
          attachments: attachments as unknown as Prisma.InputJsonValue,
          reportedById: actor.id, reportedByName: name,
        },
      });
    }).catch(async (err) => {
      await this.dropFiles(files);
      throw err;
    });
    await this.log(bug.id, 'REPORTED', `${name} reported the bug`, actor, name);
    this.notify.fire(actor.clientId, 'BUG_REPORTED', bug.id, { actorId: actor.id, bellTitle: 'Bug reported' });
    return bug;
  }

  /** The developer or an Admin: Open / In Progress / Fixed. A closed bug is reopened first. */
  async setStatus(id: string, dto: BugStatusDto, actor: BugActor) {
    const { bug, acc } = await this.load(id, actor);
    if (!acc.isAdmin && !acc.isDeveloper) throw new ForbiddenException('Only the developer or an Admin changes a bug\'s status');
    if (bug.status === 'CLOSED') throw new BadRequestException('This bug is closed — it has to be reopened first');
    if (bug.status === dto.status) return this.findOne(id, actor); // a re-pick changes nothing
    // Nothing is marked fixed with nothing said about the fix — it is what the reporter checks.
    const resolution = dto.resolution?.trim();
    if (dto.status === 'FIXED' && !resolution) throw new BadRequestException('Write the resolution notes before marking the bug fixed');
    const name = await this.actorName(actor);
    const now = new Date();
    await this.prisma.bugReport.update({
      where: { id },
      data: {
        status: dto.status,
        statusChangedAt: now,
        ...(dto.status === 'FIXED' ? { fixedAt: now, fixedById: actor.id, resolution } : { fixedAt: null, fixedById: null }),
      },
    });
    const from = BUG_STATUS_LABEL[bug.status] ?? bug.status;
    const to = BUG_STATUS_LABEL[dto.status] ?? dto.status;
    await this.log(
      id, dto.status === 'FIXED' ? 'FIXED' : 'STATUS_CHANGED', `${name} moved the bug from ${from} to ${to}`, actor, name,
      { from: bug.status, to: dto.status, ...(dto.status === 'FIXED' ? { resolution } : {}) },
    );
    if (dto.status === 'IN_PROGRESS') {
      this.notify.fire(actor.clientId, 'BUG_IN_PROGRESS', id, { actorId: actor.id, vars: { by: name }, bellTitle: 'Bug in progress' });
    } else if (dto.status === 'FIXED') {
      this.notify.fire(actor.clientId, 'BUG_FIXED', id, { actorId: actor.id, vars: { by: name }, bellTitle: 'Bug fixed — kindly close' });
    }
    return this.findOne(id, actor);
  }

  /** The reporter or an Admin confirms the fix. */
  async close(id: string, actor: BugActor) {
    const { bug, acc } = await this.load(id, actor);
    if (!acc.isAdmin && bug.reportedById !== actor.id) throw new ForbiddenException('Only the person who reported the bug or an Admin can close it');
    if (bug.status !== 'FIXED') throw new BadRequestException('A bug is closed once the developer has marked it Fixed');
    const name = await this.actorName(actor);
    const now = new Date();
    await this.prisma.bugReport.update({ where: { id }, data: { status: 'CLOSED', statusChangedAt: now, closedAt: now, closedById: actor.id } });
    await this.log(id, 'CLOSED', `${name} closed the bug`, actor, name);
    this.notify.fire(actor.clientId, 'BUG_CLOSED', id, { actorId: actor.id, vars: { by: name }, variant: 'reporter', bellTitle: 'Bug closed' });
    return this.findOne(id, actor);
  }

  /** The reporter or an Admin, with a reason: back to Open. */
  async reopen(id: string, dto: ReopenBugDto, actor: BugActor) {
    const { bug, acc } = await this.load(id, actor);
    if (!acc.isAdmin && bug.reportedById !== actor.id) throw new ForbiddenException('Only the person who reported the bug or an Admin can reopen it');
    if (bug.status !== 'FIXED' && bug.status !== 'CLOSED') throw new BadRequestException('Only a fixed or closed bug can be reopened');
    const rules = await this.rules(actor.clientId, bug);
    if (rules.limitReached) {
      throw new BadRequestException(
        `This bug has already been reopened the maximum of ${rules.maxReopens} time${rules.maxReopens === 1 ? '' : 's'}. Please report a new bug instead.`,
      );
    }
    if (!rules.windowOpen) {
      throw new BadRequestException(`The ${rules.windowDays}-day reopen window has passed. Please report a new bug instead.`);
    }
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('Give the reason for reopening');
    const name = await this.actorName(actor);
    await this.prisma.bugReport.update({
      where: { id },
      data: {
        status: 'OPEN', statusChangedAt: new Date(), reopenedCount: { increment: 1 }, reopenReason: reason,
        fixedAt: null, fixedById: null, closedAt: null, closedById: null,
      },
    });
    await this.log(id, 'REOPENED', `${name} reopened the bug`, actor, name, { reason, from: bug.status });
    this.notify.fire(actor.clientId, 'BUG_REOPENED', id, { actorId: actor.id, vars: { by: name, reason }, bellTitle: 'Bug reopened' });
    return this.findOne(id, actor);
  }

  /**
   * Closes Fixed bugs nobody closed or reopened within the organization's
   * auto-close window (`ticketAutoCloseDays`), counted from the fix — as a
   * resolved ticket the client never acknowledged. Called hourly.
   */
  async autoCloseFixed() {
    const orgs = await this.prisma.client.findMany({ select: { id: true, ticketAutoCloseDays: true } });
    let closed = 0;
    for (const org of orgs) {
      const days = org.ticketAutoCloseDays ?? DEFAULT_AUTO_CLOSE_DAYS;
      const due = await this.prisma.bugReport.findMany({
        where: { clientId: org.id, status: 'FIXED', fixedAt: { lte: new Date(Date.now() - days * DAY_MS) } },
        select: { id: true },
      });
      for (const { id } of due) {
        const now = new Date();
        // Conditional, so a close or reopen in the same instant wins.
        const res = await this.prisma.bugReport.updateMany({
          where: { id, status: 'FIXED' },
          data: { status: 'CLOSED', statusChangedAt: now, closedAt: now, closedById: null },
        });
        if (!res.count) continue;
        closed++;
        await this.prisma.bugActivity
          .create({ data: { bugId: id, type: 'CLOSED', summary: `Closed automatically — not closed within ${days} day(s) of the fix`, meta: { auto: true, days } } })
          .catch(() => undefined);
        this.notify.fire(org.id, 'BUG_CLOSED', id, { vars: { days: String(days) }, variant: 'auto', bellTitle: 'Bug closed automatically' });
      }
    }
    return { closed };
  }

  /**
   * The other side of an Email reply: the reporter writes to the developer;
   * the developer or an Admin writes to the reporter.
   */
  private async emailRecipient(bug: { reportedById: string }, actor: BugActor) {
    const targetId = bug.reportedById === actor.id ? await this.developerId(actor.clientId) : bug.reportedById;
    if (!targetId) throw new BadRequestException('No developer is set on the Organization screen — send it as chat instead');
    const u = await this.prisma.user.findFirst({
      where: { id: targetId, clientId: actor.clientId, isActive: true }, select: { id: true, name: true, username: true, email: true },
    });
    const email = u?.email?.trim();
    if (!u || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException(`${bug.reportedById === actor.id ? 'The developer' : 'The reporter'} has no email address — send it as chat instead`);
    }
    return { id: u.id, name: u.name?.trim() || u.username, email };
  }

  async addComment(id: string, dto: BugCommentDto, files: Express.Multer.File[], actor: BugActor) {
    const body = dto.body?.trim() ?? '';
    const channel = dto.channel === 'EMAIL' ? 'EMAIL' : 'CHAT';
    let bug: Awaited<ReturnType<BugReportsService['load']>>['bug'];
    let to: Awaited<ReturnType<BugReportsService['emailRecipient']>> | null = null;
    try {
      ({ bug } = await this.load(id, actor));
      if (!body && !files.length) throw new BadRequestException('Write a message or attach a file');
      if (channel === 'EMAIL') {
        if (!body) throw new BadRequestException('Write the email before sending it');
        to = await this.emailRecipient(bug, actor);
        if (!(await this.mailer.isConfigured(actor.clientId))) throw new BadRequestException('Email is not set up — send it as chat instead');
      }
    } catch (err) {
      await this.dropFiles(files);
      throw err;
    }
    const name = await this.actorName(actor);
    const attachments = files.map((f) => ({ fileName: f.originalname, filePath: served(f.filename) }));
    let comment = await this.prisma.bugComment.create({
      data: {
        bugId: bug.id, authorId: actor.id, authorName: name, body, channel, emailTo: to?.email ?? null,
        attachments: attachments as unknown as Prisma.InputJsonValue,
      },
    });
    // The email *is* the action here (as a ticket's Email reply), so it is sent before answering.
    if (to) {
      let status = 'SENT';
      try {
        const org = await this.prisma.client.findUnique({ where: { id: actor.clientId }, select: { name: true } });
        const link = `/bug-reports/${bug.id}`;
        const { html, text } = renderLetter({
          greetName: to.name,
          intro: body,
          link: { label: 'View Bug', url: portalLink(link) },
          orgName: org?.name,
        });
        await this.mailer.sendMail({
          to: to.email,
          subject: `Re: [${bug.bugNumber}] ${bug.subject}`,
          html, text,
          attachments: files.map((f) => ({ filename: f.originalname, path: f.path })),
        }, actor.clientId);
      } catch (err) {
        status = 'FAILED';
        this.logger.error(`Email reply on ${bug.bugNumber} failed`, err instanceof Error ? err.stack : String(err));
      }
      comment = await this.prisma.bugComment.update({ where: { id: comment.id }, data: { emailStatus: status } });
    }
    await this.log(id, 'COMMENT_ADDED', to ? `${name} emailed ${to.name}` : `${name} sent a message`, actor, name);
    this.notify.fire(actor.clientId, 'BUG_COMMENTED', id, {
      actorId: actor.id, vars: { by: name, comment: body || '(file attached)' }, bellTitle: 'New message on a bug',
      // The email reply already reached them — a bell only.
      noEmailTo: to ? [to.id] : undefined,
    });
    return comment;
  }
}
