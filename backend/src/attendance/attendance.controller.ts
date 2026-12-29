import {
  BadRequestException, Body, Controller, Get, Param, Post, Query, Request, Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { diskStorage } from 'multer';
import { randomUUID } from 'crypto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { sendWorkbook, rangeStamp } from '../lib/spreadsheet';
import { AttendanceService, ATTENDANCE_UPLOADS, type AttendanceActor } from './attendance.service';
import { CheckInDto, CheckOutDto, ExceptionDecisionDto, FaceDecisionDto, FaceVerifyDto, MissedCheckOutDto, MissedDecisionDto } from './dto/attendance.dto';
import type { FaceKind } from './face-check.service';

type AuthedRequest = { user: AttendanceActor };

/**
 * The live photo: JPEG/PNG/WebP only, 5 MB at most. The screen takes it from
 * the camera — it offers no upload (client request).
 */
const photo = () => FileInterceptor('photo', {
  storage: diskStorage({
    destination: ATTENDANCE_UPLOADS,
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${file.mimetype === 'image/png' ? '.png' : file.mimetype === 'image/webp' ? '.webp' : '.jpg'}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)
    ? cb(null, true)
    : cb(new BadRequestException('The photo must be an image'), false)),
});

/** Attendance / Field Visit — internal staff only; who sees what is the service's call. */
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/attendance')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get('me')
  me(@Request() req: AuthedRequest) {
    return this.attendance.me(req.user);
  }

  @Get('customers')
  customers(@Request() req: AuthedRequest) {
    return this.attendance.customers(req.user);
  }

  @Get('team-members')
  teamMembers(@Request() req: AuthedRequest) {
    return this.attendance.teamMembers(req.user);
  }

  @Get('missed')
  missed(@Request() req: AuthedRequest) {
    return this.attendance.missedList(req.user);
  }

  /** Check-ins made outside the customer's locations, awaiting an Admin. */
  @Get('exceptions')
  exceptions(@Request() req: AuthedRequest) {
    return this.attendance.exceptionList(req.user);
  }

  /** Check-ins / check-outs whose face check failed and were sent for an Admin (client request). */
  @Get('face-requests')
  faceRequests(@Request() req: AuthedRequest) {
    return this.attendance.faceList(req.user);
  }

  @Post('face-requests/:id/decision')
  faceDecision(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: FaceDecisionDto) {
    return this.attendance.decideFace(req.user, id, dto);
  }

  // Declared before any `:id` route, or the param swallows it.
  @Get('export')
  async export(@Request() req: AuthedRequest, @Res() res: Response, @Query() q: Record<string, string>) {
    const book = await this.attendance.exportTeam(req.user, q);
    sendWorkbook(res, `attendance-${rangeStamp(q.from, q.to)}.xlsx`, book);
  }

  @Get()
  list(@Request() req: AuthedRequest, @Query() q: Record<string, string>) {
    return this.attendance.list(req.user, q);
  }

  /** Check the face as soon as the photo is taken (client request) — the punch then names the passed round. */
  @Post('face-verify')
  @UseInterceptors(photo())
  faceVerify(@Request() req: AuthedRequest, @Body() dto: FaceVerifyDto, @UploadedFile() file?: Express.Multer.File) {
    return this.attendance.faceVerify(req.user, dto.kind as FaceKind, file);
  }

  @Post('check-in')
  @UseInterceptors(photo())
  checkIn(@Request() req: AuthedRequest, @Body() dto: CheckInDto, @UploadedFile() file?: Express.Multer.File) {
    return this.attendance.checkIn(req.user, dto, file);
  }

  @Post('check-out')
  @UseInterceptors(photo())
  checkOut(@Request() req: AuthedRequest, @Body() dto: CheckOutDto, @UploadedFile() file?: Express.Multer.File) {
    return this.attendance.checkOut(req.user, dto, file);
  }

  @Post(':id/missed-reason')
  missedReason(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: MissedCheckOutDto) {
    return this.attendance.submitMissed(req.user, id, dto);
  }

  @Post(':id/exception-decision')
  exceptionDecision(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: ExceptionDecisionDto) {
    return this.attendance.decideException(req.user, id, dto);
  }

  @Post(':id/missed-decision')
  missedDecision(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: MissedDecisionDto) {
    return this.attendance.decideMissed(req.user, id, dto);
  }
}
