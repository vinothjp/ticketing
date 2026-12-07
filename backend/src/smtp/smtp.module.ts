import { EmailTemplatesModule } from '../email-templates/email-templates.module';
import { Module } from '@nestjs/common';
import { SmtpService } from './smtp.service';
import { SmtpController } from './smtp.controller';
import { SmtpTenantController } from './smtp-tenant.controller';
import { MailModule } from '../mail/mail.module';

@Module({
  imports: [MailModule, EmailTemplatesModule],
  providers: [SmtpService],
  controllers: [SmtpController, SmtpTenantController],
})
export class SmtpModule {}
