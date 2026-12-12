import { Module } from '@nestjs/common';
import { TicketsModule } from '../tickets/tickets.module';
import { ChangeRequestsModule } from '../change-requests/change-requests.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MailModule } from '../mail/mail.module';
import { EmailTemplatesModule } from '../email-templates/email-templates.module';
import { TransportsController } from './transports.controller';
import { MyTransportsController } from './my-transports.controller';
import { TransportsService } from './transports.service';

@Module({
  imports: [TicketsModule, ChangeRequestsModule, NotificationsModule, MailModule, EmailTemplatesModule],
  controllers: [TransportsController, MyTransportsController],
  providers: [TransportsService],
})
export class TransportsModule {}
