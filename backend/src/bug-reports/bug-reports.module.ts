import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { NotificationRulesModule } from '../notification-rules/notification-rules.module';
import { MailModule } from '../mail/mail.module';
import { EmailTemplatesModule } from '../email-templates/email-templates.module';
import { BugReportsController } from './bug-reports.controller';
import { BugReportsService } from './bug-reports.service';
import { BugNotifyService } from './bug-notify.service';
import { BugAutoCloseService } from './bug-auto-close.service';

@Module({
  imports: [NotificationsModule, NotificationRulesModule, MailModule, EmailTemplatesModule],
  providers: [BugReportsService, BugNotifyService, BugAutoCloseService],
  controllers: [BugReportsController],
})
export class BugReportsModule {}
