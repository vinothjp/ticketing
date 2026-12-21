import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { NotificationRulesModule } from '../notification-rules/notification-rules.module';
import { MailModule } from '../mail/mail.module';
import { EmailTemplatesModule } from '../email-templates/email-templates.module';
import { LeaveNotifyService } from './leave-notify.service';
import { LeaveController } from './leave.controller';
import { LeaveService } from './leave.service';

@Module({
  imports: [NotificationsModule, NotificationRulesModule, MailModule, EmailTemplatesModule],
  providers: [LeaveService, LeaveNotifyService],
  controllers: [LeaveController],
})
export class LeaveModule {}
