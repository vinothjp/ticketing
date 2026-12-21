import {
  Body, Controller, Get, Param, Post, Query, Request, Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { sendWorkbook, rangeStamp } from '../lib/spreadsheet';
import { LeaveService, type LeaveActor } from './leave.service';
import { CreateLeaveDto, LeaveCancelDto, LeaveDecisionDto } from './dto/leave.dto';

type AuthedRequest = { user: LeaveActor };

/** Leave & Permission — internal staff only; who sees and decides what is the service's call. */
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/leave-requests')
export class LeaveController {
  constructor(private readonly leave: LeaveService) {}

  // Fixed paths are declared before `:id`, or the param swallows them.
  @Get('summary')
  summary(@Request() req: AuthedRequest) {
    return this.leave.summary(req.user);
  }

  @Get('people')
  people(@Request() req: AuthedRequest) {
    return this.leave.people(req.user);
  }

  @Get('balance')
  balance(@Request() req: AuthedRequest, @Query('userId') userId: string | undefined, @Query('month') month: string) {
    return this.leave.balance(req.user, userId, month);
  }

  @Get('export')
  async export(@Request() req: AuthedRequest, @Res() res: Response, @Query() q: Record<string, string>) {
    sendWorkbook(res, `leave-permission-${rangeStamp(q.from, q.to)}.xlsx`, await this.leave.exportRows(req.user, q));
  }

  @Get('import-template')
  importTemplate(@Res() res: Response) {
    sendWorkbook(res, 'leave-permission-import-template.xlsx', this.leave.importTemplate());
  }

  @Post('import')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  import(@Request() req: AuthedRequest, @UploadedFile() file: Express.Multer.File) {
    return this.leave.importSheet(req.user, file);
  }

  @Get()
  list(@Request() req: AuthedRequest, @Query() q: Record<string, string>) {
    return this.leave.list(req.user, q);
  }

  @Post()
  create(@Request() req: AuthedRequest, @Body() dto: CreateLeaveDto) {
    return this.leave.create(req.user, dto);
  }

  @Get(':id')
  one(@Request() req: AuthedRequest, @Param('id') id: string) {
    return this.leave.one(req.user, id);
  }

  @Post(':id/decision')
  decide(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: LeaveDecisionDto) {
    return this.leave.decide(req.user, id, dto);
  }

  @Post(':id/cancel-request')
  requestCancel(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: LeaveCancelDto) {
    return this.leave.requestCancel(req.user, id, dto);
  }

  @Post(':id/cancel-decision')
  decideCancel(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: LeaveDecisionDto) {
    return this.leave.decideCancel(req.user, id, dto);
  }

  @Post(':id/cancel')
  cancel(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: LeaveCancelDto) {
    return this.leave.cancel(req.user, id, dto);
  }
}
