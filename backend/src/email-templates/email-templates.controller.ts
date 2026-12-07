import { Body, Controller, Delete, Get, Param, Post, Put, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { EmailTemplatesService } from './email-templates.service';
import { PreviewEmailTemplateDto, SaveEmailTemplateDto } from './dto/email-template.dto';

type AuthedRequest = { user: { id: string; clientId: string } };

/** The email template editor on the Email Configuration screen — tenant Admins only. */
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles('Admin')
@Controller('api/email-templates')
export class EmailTemplatesController {
  constructor(private service: EmailTemplatesService) {}

  /** The events that have an editable template (declared before ':event'). */
  @Get('events')
  events() {
    return this.service.templatedEvents();
  }

  /** The "Other" emails with their fixed recipients (declared before ':event'). */
  @Get('other')
  other() {
    return this.service.otherEvents();
  }

  @Get(':event')
  forEvent(@Param('event') event: string, @Request() req: AuthedRequest) {
    return this.service.forEvent(req.user.clientId, event);
  }

  @Post(':event/preview')
  preview(@Param('event') event: string, @Body() dto: PreviewEmailTemplateDto, @Request() req: AuthedRequest) {
    return this.service.preview(req.user.clientId, event, dto.recipient, dto);
  }

  @Put(':event/:recipient')
  save(
    @Param('event') event: string, @Param('recipient') recipient: string, @Body() dto: SaveEmailTemplateDto,
    @Request() req: AuthedRequest, @Query('variant') variant = '',
  ) {
    return this.service.save(req.user.clientId, event, recipient, variant, dto, req.user.id);
  }

  @Delete(':event/:recipient')
  reset(@Param('event') event: string, @Param('recipient') recipient: string, @Request() req: AuthedRequest, @Query('variant') variant = '') {
    return this.service.reset(req.user.clientId, event, recipient, variant);
  }
}
