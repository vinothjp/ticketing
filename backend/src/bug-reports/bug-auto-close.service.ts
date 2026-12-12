import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BugReportsService } from './bug-reports.service';

/**
 * Closes Fixed bugs nobody closed within the Organization screen's auto-close
 * window — the ticket rule, applied to bugs (client request). Hourly, on a
 * plain interval like `TicketAutoCloseService`.
 */
@Injectable()
export class BugAutoCloseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BugAutoCloseService.name);
  private timer?: NodeJS.Timeout;
  private readonly EVERY_MS = 60 * 60 * 1000;

  constructor(private bugs: BugReportsService) {}

  onModuleInit() {
    setTimeout(() => void this.sweep(), 50_000);
    this.timer = setInterval(() => void this.sweep(), this.EVERY_MS);
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async sweep() {
    try {
      const { closed } = await this.bugs.autoCloseFixed();
      if (closed) this.logger.log(`Auto-closed ${closed} fixed bug(s)`);
    } catch (e) {
      this.logger.error(`Bug auto-close sweep failed: ${(e as Error).message}`);
    }
  }
}
