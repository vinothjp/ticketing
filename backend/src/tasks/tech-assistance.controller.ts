import { Body, Controller, Delete, Get, Param, Patch, Post, Request, UseGuards } from '@nestjs/common';
import { TechAssistanceService } from './tech-assistance.service';
import { ReopenTechAssistanceDto, RequestTechAssistanceDto, TechConsultantDto } from './dto/tech-assistance.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';

type AuthedRequest = { user: { id: string; clientId: string; roles: string[] } };

// Staff only: technical assistance is internal work, like the tasks under it.
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/tickets/:ticketId/tech-assistance')
export class TechAssistanceController {
  constructor(private service: TechAssistanceService) {}

  @Get()
  list(@Param('ticketId') ticketId: string, @Request() req: AuthedRequest) {
    return this.service.list(ticketId, req.user.clientId, req.user);
  }

  @Post()
  request(@Param('ticketId') ticketId: string, @Body() dto: RequestTechAssistanceDto, @Request() req: AuthedRequest) {
    return this.service.request(ticketId, req.user.clientId, dto.category, dto.consultantUserId, req.user);
  }

  @Patch(':id')
  reassign(@Param('ticketId') ticketId: string, @Param('id') id: string, @Body() dto: TechConsultantDto, @Request() req: AuthedRequest) {
    return this.service.reassign(ticketId, id, req.user.clientId, dto.consultantUserId, req.user);
  }

  @Delete(':id')
  remove(@Param('ticketId') ticketId: string, @Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.remove(ticketId, id, req.user.clientId, req.user);
  }

  @Post(':id/complete')
  complete(@Param('ticketId') ticketId: string, @Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.complete(ticketId, id, req.user.clientId, req.user);
  }

  @Post(':id/reopen')
  reopen(@Param('ticketId') ticketId: string, @Param('id') id: string, @Body() dto: ReopenTechAssistanceDto, @Request() req: AuthedRequest) {
    return this.service.reopen(ticketId, id, req.user.clientId, dto, req.user);
  }
}
