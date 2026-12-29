import { Body, Controller, Get, Param, Post, Query, Request, Res, UseGuards, BadRequestException } from '@nestjs/common';
import type { Response } from 'express';
import { sendWorkbook, stamp } from '../lib/spreadsheet';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { TransportsService } from './transports.service';
import { AddTransportDto, ExportStaffTransportsDto, MoveTransportDto, SetTicketTrRequiredDto, SetTransportBasisDto } from './dto/transport.dto';

type AuthedRequest = { user: { id: string; clientId: string; roles: string[] } };

/** The TR Review screen and the task windows' Transport Requests section — staff only. */
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/transports')
export class TransportsController {
  constructor(private transports: TransportsService) {}

  @Get()
  list(@Request() req: AuthedRequest) {
    return this.transports.list(req.user);
  }

  /** The list as a spreadsheet — a POST because the body carries the ids on screen. Before the `:id` routes. */
  @Post('export')
  async export(@Body() dto: ExportStaffTransportsDto, @Request() req: AuthedRequest, @Res() res: Response) {
    sendWorkbook(res, `tr-review-${stamp()}.xlsx`, await this.transports.exportForStaff(req.user, dto.ids));
  }

  /** One task's TRs. Declared before the `:id` routes. */
  @Get('task')
  forTask(@Query('kind') kind: string, @Query('taskId') taskId: string, @Request() req: AuthedRequest) {
    if ((kind !== 'TICKET_TASK' && kind !== 'CR_TASK' && kind !== 'TICKET') || !taskId) throw new BadRequestException('kind and taskId are required');
    return this.transports.forTask(kind, taskId, req.user);
  }

  /** The ticket's TR required box (client request — TRs raised on the ticket itself). */
  @Post('ticket/:ticketId/required')
  setTicketRequired(@Param('ticketId') ticketId: string, @Body() dto: SetTicketTrRequiredDto, @Request() req: AuthedRequest) {
    return this.transports.setTicketRequired(ticketId, dto.required, req.user);
  }

  @Post()
  add(@Body() dto: AddTransportDto, @Request() req: AuthedRequest) {
    return this.transports.add(dto, req.user);
  }

  /** The TR's Basis consultant (client request): an Admin or the starred Basis lead reassigns it. */
  @Post(':id/basis')
  setBasis(@Param('id') id: string, @Body() dto: SetTransportBasisDto, @Request() req: AuthedRequest) {
    return this.transports.setBasis(id, dto.userId, req.user);
  }

  @Post(':id/move')
  move(@Param('id') id: string, @Body() dto: MoveTransportDto, @Request() req: AuthedRequest) {
    return this.transports.move(id, dto, req.user);
  }
}
