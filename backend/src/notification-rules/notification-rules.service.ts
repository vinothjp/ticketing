import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AnyNotificationEvent, DEFAULT_RULES, EVENTS_ADDED_IN, NOTIFICATION_RULES_VERSION, NotificationRuleInput,
} from './notification-vocab';

const SELECT = { id: true, event: true, recipients: true, email: true, bell: true, sortOrder: true } as const;

/**
 * The Email Configuration matrix — the one place that decides who hears of the
 * ticket and ticket-task events, and how (`TicketsService.fireEvent` reads `forEvent`).
 */
@Injectable()
export class NotificationRulesService {
  constructor(private prisma: PrismaService) {}

  /**
   * The tenant's rules in screen order. A tenant with none is seeded with the
   * defaults; one seeded before an event existed gets that event's default rows
   * once (`Client.notificationRulesVersion`), so new events never start silent.
   */
  async list(clientId: string) {
    const count = await this.prisma.notificationRule.count({ where: { clientId } });
    if (!count) {
      await this.prisma.$transaction([
        this.prisma.notificationRule.createMany({
          data: DEFAULT_RULES.map((r, i) => ({ clientId, ...r, sortOrder: i })),
        }),
        this.prisma.client.update({ where: { id: clientId }, data: { notificationRulesVersion: NOTIFICATION_RULES_VERSION } }),
      ]);
    } else {
      await this.seedLaterEvents(clientId);
    }
    return this.prisma.notificationRule.findMany({ where: { clientId }, orderBy: { sortOrder: 'asc' }, select: SELECT });
  }

  /** Adds the default rows of every event introduced after this tenant was seeded — once. */
  private async seedLaterEvents(clientId: string) {
    const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { notificationRulesVersion: true } });
    const from = org?.notificationRulesVersion ?? NOTIFICATION_RULES_VERSION;
    if (from >= NOTIFICATION_RULES_VERSION) return;
    const events = new Set<string>();
    for (let v = from + 1; v <= NOTIFICATION_RULES_VERSION; v++) for (const e of EVENTS_ADDED_IN[v] ?? []) events.add(e);
    const existing = await this.prisma.notificationRule.findMany({ where: { clientId }, select: { event: true, sortOrder: true } });
    const have = new Set(existing.map((r) => r.event));
    let next = existing.reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1;
    const add = DEFAULT_RULES.filter((r) => events.has(r.event) && !have.has(r.event));
    // Conditional on the version still being old, so two first loads racing
    // can't both add the rows.
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.client.updateMany({
        where: { id: clientId, notificationRulesVersion: from },
        data: { notificationRulesVersion: NOTIFICATION_RULES_VERSION },
      });
      if (!claimed.count || !add.length) return;
      await tx.notificationRule.createMany({ data: add.map((r) => ({ clientId, ...r, sortOrder: next++ })) });
    });
  }

  /** Every row for one event (an event may have several). Seeds a tenant that has none. */
  async forEvent(clientId: string, event: AnyNotificationEvent) {
    return (await this.list(clientId)).filter((r) => r.event === event);
  }

  /** Replaces the whole matrix; row order is the array order. */
  async save(clientId: string, rules: NotificationRuleInput[]) {
    rules.forEach((r, i) => {
      if (!r.email && !r.bell) throw new BadRequestException(`Row ${i + 1}: tick Email, Bell or both`);
    });
    await this.prisma.$transaction([
      this.prisma.notificationRule.deleteMany({ where: { clientId } }),
      this.prisma.notificationRule.createMany({
        data: rules.map((r, i) => ({
          clientId,
          event: r.event,
          recipients: [...new Set(r.recipients)],
          email: r.email,
          bell: r.bell,
          sortOrder: i,
        })),
      }),
    ]);
    return this.prisma.notificationRule.findMany({ where: { clientId }, orderBy: { sortOrder: 'asc' }, select: SELECT });
  }
}
