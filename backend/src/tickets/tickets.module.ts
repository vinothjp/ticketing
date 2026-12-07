import { EmailTemplatesModule } from '../email-templates/email-templates.module';
import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TeamViewerInterceptor } from './team-viewer.interceptor';
import { TicketsService } from './tickets.service';
import { TicketAutoCloseService } from './ticket-auto-close.service';
import { TicketSlaEscalationService } from './ticket-sla-escalation.service';
import {
  TicketsController,
  FieldCatalogController,
} from './tickets.controller';
import { TemplatesModule } from '../templates/templates.module';
import { ActivityModule } from '../activity/activity.module';
import { MailModule } from '../mail/mail.module';
import { ProductsModule } from '../products/products.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CustomerCompaniesModule } from '../customer-companies/customer-companies.module';
import { NotificationRulesModule } from '../notification-rules/notification-rules.module';

@Module({
  imports: [TemplatesModule, ActivityModule, MailModule, ProductsModule, NotificationsModule, CustomerCompaniesModule, NotificationRulesModule, EmailTemplatesModule],
  providers: [
    TicketsService, TicketAutoCloseService, TicketSlaEscalationService,
    // Applies to every `api/tickets/:id` write, wherever its controller lives.
    { provide: APP_INTERCEPTOR, useClass: TeamViewerInterceptor },
  ],
  controllers: [TicketsController, FieldCatalogController],
  exports: [TicketsService],
})
export class TicketsModule {}
