import { Controller, Get, Param, Post, Query, Request, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { rangeStamp, sendWorkbook } from '../lib/spreadsheet';
import { SspTicketsService, type SspTicketQuery, type SspViewer } from './ssp-tickets.service';

type AuthedRequest = { user: SspViewer & { clientId: string } };

/**
 * SSP Closed Tickets — tickets closed in the previous system, read-only. Who may
 * read is the service's call (staff all; a company admin their company's).
 * Only an Admin imports.
 */
@UseGuards(JwtAuthGuard, TenantGuard)
@Controller('api/ssp-tickets')
export class SspTicketsController {
  constructor(private readonly ssp: SspTicketsService) {}

  // Declared before `:id`, or the param route swallows them.
  @Get('import-template')
  @UseGuards(RolesGuard)
  @Roles('Admin')
  template(@Res() res: Response) {
    sendWorkbook(res, 'ssp-closed-tickets-template.xlsx', this.ssp.importTemplate());
  }

  @Post('import')
  @UseGuards(RolesGuard)
  @Roles('Admin')
  // SSP's report is ~49,000 rows (3.6 MB); room for a larger one.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 25 * 1024 * 1024 } }))
  importSheet(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.ssp.importSheet(req.user.clientId, file);
  }

  @Get('export')
  async exportSheet(@Query() query: SspTicketQuery, @Request() req: AuthedRequest, @Res() res: Response) {
    const book = await this.ssp.exportSheet(req.user.clientId, req.user, query);
    sendWorkbook(res, `ssp-closed-tickets-${rangeStamp(query.from, query.to)}.xlsx`, book);
  }

  @Get('facets')
  facets(@Request() req: AuthedRequest) {
    return this.ssp.facets(req.user.clientId, req.user);
  }

  @Get()
  list(@Query() query: SspTicketQuery, @Request() req: AuthedRequest) {
    return this.ssp.list(req.user.clientId, req.user, query);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.ssp.findOne(req.user.clientId, req.user, id);
  }
}
