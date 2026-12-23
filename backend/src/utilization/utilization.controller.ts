import { Controller, Get, Param, Query, Request, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { sendWorkbook } from '../lib/spreadsheet';
import { UtilizationService, type UtilActor, type UtilFilters } from './utilization.service';

type AuthedRequest = { user: UtilActor };

/** Resource Utilization — internal staff; who is in the report is the service's call. */
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/utilization')
export class UtilizationController {
  constructor(private readonly utilization: UtilizationService) {}

  // Declared before any param route, like every export.
  @Get('export')
  async export(@Request() req: AuthedRequest, @Res() res: Response, @Query() q: UtilFilters) {
    const { book, from, to, kind } = await this.utilization.exportBook(req.user, q);
    const label = kind === 'cr' ? 'change-requests' : kind === 'all' ? 'all' : 'tickets';
    sendWorkbook(res, `resource-utilization-${label}-${from}_to_${to}.xlsx`, book);
  }

  // One employee's work behind their row (client request). Export first, like every export.
  @Get('employee/:userId/export')
  async employeeExport(@Request() req: AuthedRequest, @Res() res: Response, @Param('userId') userId: string, @Query() q: UtilFilters) {
    const { book, from, to, name } = await this.utilization.employeeExport(req.user, userId, q);
    const safe = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'employee';
    sendWorkbook(res, `utilization-${safe}-${from}_to_${to}.xlsx`, book);
  }

  @Get('employee/:userId')
  employeeWork(@Request() req: AuthedRequest, @Param('userId') userId: string, @Query() q: UtilFilters) {
    return this.utilization.employeeWork(req.user, userId, q);
  }

  @Get()
  report(@Request() req: AuthedRequest, @Query() q: UtilFilters) {
    return this.utilization.report(req.user, q);
  }
}
