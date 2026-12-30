import { Controller, Get, Query, Request, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { sendWorkbook } from '../lib/spreadsheet';
import { UtilizationService, type UtilActor, type UtilFilters } from './utilization.service';

type AuthedRequest = { user: UtilActor };

/** Resource Utilization — Admins, Managers, account and project managers (`mayView`); who is in the report is the service's call. */
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/utilization')
export class UtilizationController {
  constructor(private readonly utilization: UtilizationService) {}

  /** Whether the caller gets the screen — drives the sidebar item and the page. */
  @Get('access')
  async access(@Request() req: AuthedRequest) {
    return { allowed: await this.utilization.mayView(req.user) };
  }

  // Declared before any param route, like every export.
  @Get('export')
  async export(@Request() req: AuthedRequest, @Res() res: Response, @Query() q: UtilFilters) {
    const { book, from, to, kind } = await this.utilization.exportBook(req.user, q);
    const label = kind === 'cr' ? 'change-requests' : kind === 'all' ? 'all' : 'tickets';
    sendWorkbook(res, `resource-utilization-${label}-${from}_to_${to}.xlsx`, book);
  }

  @Get()
  report(@Request() req: AuthedRequest, @Query() q: UtilFilters) {
    return this.utilization.report(req.user, q);
  }
}
