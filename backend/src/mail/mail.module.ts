import { Module } from '@nestjs/common';
import { MailerService } from './mailer.service';
import { EmailTemplatesModule } from '../email-templates/email-templates.module';

@Module({
  // The password reset email's words are an "Other" email template.
  imports: [EmailTemplatesModule],
  providers: [MailerService],
  exports: [MailerService],
})
export class MailModule {}
