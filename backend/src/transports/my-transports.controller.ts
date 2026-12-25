import { Body, Controller, Get, Post, Request, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { sendWorkbook, stamp } from '../lib/spreadsheet';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { CustomerAdminGuard } from '../auth/customer-admin.guard';
import { TransportsService } from './transports.service';
import { DecideTransportsDto, ExportTransportsDto } from './dto/transport.dto';

type AuthedRequest = { user: { id: string; clientId: string; roles: string[]; customerCompanyId?: string | null } };

/**
 * The customer's TR Review (client request): their company's Transport
 * Requests, and Approve / Reject on those awaiting them before production.
 */
@UseGuards(JwtAuthGuard, TenantGuard)
@Controller('api/my-transports')
export class MyTransportsController {
  constructor(private transports: TransportsService) {}

  /** Drives the nav item: a Customer admin with an S/4HANA product that approves TRs. */
  @Get('access')
  access(@Request() req: AuthedRequest) {
    return this.transports.customerAccess(req.user);
  }

  @Get()
  @UseGuards(CustomerAdminGuard)
  list(@Request() req: AuthedRequest) {
    return this.transports.listForCustomer(req.user);
  }

  /** The list as a spreadsheet — a POST because the body carries the ids on screen. */
  @Post('export')
  @UseGuards(CustomerAdminGuard)
  async export(@Body() dto: ExportTransportsDto, @Request() req: AuthedRequest, @Res() res: Response) {
    sendWorkbook(res, `tr-review-${stamp()}.xlsx`, await this.transports.exportForCustomer(req.user, dto.ids));
  }

  @Post('decide')
  @UseGuards(CustomerAdminGuard)
  decide(@Body() dto: DecideTransportsDto, @Request() req: AuthedRequest) {
    return this.transports.decide(dto, req.user);
  }
}
