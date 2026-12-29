import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AnyNotificationEvent, DEFAULT_RULES, EVENTS_ADDED_IN, EVENTS_SPLIT_IN, NOTIFICATION_EVENTS, NOTIFICATION_RECIPIENTS,
  NOTIFICATION_RULES_VERSION, NotificationRuleInput, ROWS_ADDED_IN, STARS_ADDED_IN, starsFor,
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
        this.prisma.client.update({
          where: { id: clientId },
          data: { notificationRulesVersion: NOTIFICATION_RULES_VERSION, notificationMainRecipients: starsFor(DEFAULT_RULES) },
        }),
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
    const splits: Record<string, AnyNotificationEvent[]> = {};
    for (let v = from + 1; v <= NOTIFICATION_RULES_VERSION; v++) Object.assign(splits, EVENTS_SPLIT_IN[v] ?? {});
    const existing = await this.prisma.notificationRule.findMany({
      where: { clientId }, select: { id: true, event: true, recipients: true, email: true, bell: true, sortOrder: true },
    });
    let next = existing.reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1;
    // A split event's rows are copied onto each new event — the tenant's own
    // recipients and modes — so nobody hears more or less than before.
    const splitRows = existing.filter((r) => splits[r.event]);
    const copies = splitRows.flatMap((r) => splits[r.event].map((event) => ({
      event, recipients: r.recipients, email: r.email, bell: r.bell,
    })));
    const have = new Set([...existing.map((r) => r.event), ...copies.map((c) => c.event)]);
    const extraRows: NotificationRuleInput[] = [];
    for (let v = from + 1; v <= NOTIFICATION_RULES_VERSION; v++) extraRows.push(...(ROWS_ADDED_IN[v] ?? []));
    const add = [
      ...copies,
      ...DEFAULT_RULES.filter((r) => events.has(r.event) && !have.has(r.event)),
      // A new recipient on an event the tenant already has — only where it has that event.
      ...extraRows.filter((r) => have.has(r.event)),
    ];
    // Conditional on the version still being old, so two first loads racing
    // can't both add the rows.
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.client.updateMany({
        where: { id: clientId, notificationRulesVersion: from },
        data: { notificationRulesVersion: NOTIFICATION_RULES_VERSION },
      });
      if (!claimed.count) return;
      if (splitRows.length) await tx.notificationRule.deleteMany({ where: { id: { in: splitRows.map((r) => r.id) } } });
      if (add.length) await tx.notificationRule.createMany({ data: add.map((r) => ({ clientId, ...r, sortOrder: next++ })) });
      // The default stars (one email, To + CC), once — beside any the admin already set.
      if (from < STARS_ADDED_IN) {
        const rows = [...existing.filter((r) => !splitRows.includes(r)), ...add];
        const org = await tx.client.findUnique({ where: { id: clientId }, select: { notificationMainRecipients: true } });
        const have = org?.notificationMainRecipients;
        const current = have && typeof have === 'object' && !Array.isArray(have) ? (have as Record<string, string>) : {};
        await tx.client.update({ where: { id: clientId }, data: { notificationMainRecipients: starsFor(rows, current) } });
      }
    });
  }

  /**
   * Every row for one event (an event may have several). Seeds a tenant that has
   * none. An event the tenant switched off has no rows — it sends nothing.
   */
  async forEvent(clientId: string, event: AnyNotificationEvent) {
    if ((await this.disabledEvents(clientId)).includes(event)) return [];
    return (await this.list(clientId)).filter((r) => r.event === event);
  }

  /** The events switched off on the Email Configuration screen. */
  async disabledEvents(clientId: string): Promise<string[]> {
    const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { disabledNotificationEvents: true } });
    return org?.disabledNotificationEvents ?? [];
  }

  /**
   * The starred recipient per event (client request): an event with one sends a
   * single email — that recipient in To, everyone else it emails on CC.
   */
  async mainRecipients(clientId: string): Promise<Record<string, string>> {
    const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { notificationMainRecipients: true } });
    const v = org?.notificationMainRecipients;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
  }

  /** One event's starred recipient, if it still emails them — else null (separate emails). */
  async mainFor(clientId: string, event: AnyNotificationEvent, rows: { recipients: string[]; email: boolean }[]): Promise<string | null> {
    const main = (await this.mainRecipients(clientId))[event];
    return main && rows.some((r) => r.email && r.recipients.includes(main)) ? main : null;
  }

  /** Replaces the whole matrix; row order is the array order. */
  async save(clientId: string, rules: NotificationRuleInput[], disabledEvents?: string[], mainRecipients?: Record<string, string>) {
    rules.forEach((r, i) => {
      if (!r.email && !r.bell) throw new BadRequestException(`Row ${i + 1}: tick Email, Bell or both`);
    });
    // A star sits on one of the event's emailed recipients; anything else is dropped.
    const stars = mainRecipients
      ? Object.fromEntries(Object.entries(mainRecipients).filter(([event, who]) =>
          (NOTIFICATION_EVENTS as readonly string[]).includes(event)
          && (NOTIFICATION_RECIPIENTS as readonly string[]).includes(who)
          && rules.some((r) => r.event === event && r.email && r.recipients.includes(who))))
      : undefined;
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
    if (disabledEvents) {
      await this.prisma.client.update({ where: { id: clientId }, data: { disabledNotificationEvents: [...new Set(disabledEvents)] } });
    }
    if (stars) await this.prisma.client.update({ where: { id: clientId }, data: { notificationMainRecipients: stars } });
    return this.prisma.notificationRule.findMany({ where: { clientId }, orderBy: { sortOrder: 'asc' }, select: SELECT });
  }
}
