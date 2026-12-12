import { Module } from '@nestjs/common';
import { ChangeRequestsController } from './change-requests.controller';
import { MyChangeRequestsController } from './my-change-requests.controller';
import { ChangeRequestsService } from './change-requests.service';
import { CrOptionsService } from './cr-options.service';
import { CrAttachmentsService } from './cr-attachments.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { NotificationRulesModule } from '../notification-rules/notification-rules.module';
import { MailModule } from '../mail/mail.module';
import { EmailTemplatesModule } from '../email-templates/email-templates.module';
import { CrNotifyService } from './cr-notify.service';
import { CrFlowService } from './cr-flow.service';
import { CrUatService } from './cr-uat.service';

@Module({
  imports: [NotificationsModule, NotificationRulesModule, MailModule, EmailTemplatesModule],
  controllers: [ChangeRequestsController, MyChangeRequestsController],
  providers: [ChangeRequestsService, CrOptionsService, CrAttachmentsService, CrNotifyService, CrFlowService, CrUatService],
  // The unified Option List registry reuses the CR option store's seeding.
  exports: [CrOptionsService, ChangeRequestsService],
})
export class ChangeRequestsModule {}
