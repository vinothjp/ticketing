import {
  BadRequestException, Body, Controller, Get, Param, Post, Query, Request, Res, UploadedFile, UploadedFiles, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { diskStorage } from 'multer';
import { randomUUID } from 'crypto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { sendWorkbook, rangeStamp } from '../lib/spreadsheet';
import { TravelService, TRAVEL_UPLOADS, type TravelActor } from './travel.service';
import { EndTripDto, StartTripDto } from './dto/travel.dto';

type AuthedRequest = { user: TravelActor };

/** Odometer and receipt photos: JPEG/PNG/WebP only, 8 MB at most, written under uploads/travel. */
const upload = {
  storage: diskStorage({
    destination: TRAVEL_UPLOADS,
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${file.mimetype === 'image/png' ? '.png' : file.mimetype === 'image/webp' ? '.webp' : '.jpg'}`),
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req: unknown, file: Express.Multer.File, cb: (e: Error | null, ok: boolean) => void) =>
    (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)
      ? cb(null, true)
      : cb(new BadRequestException('The photo must be an image'), false)),
};

/** Travel & Client Visits — internal staff only; who sees what is the service's call. */
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/travel')
export class TravelController {
  constructor(private readonly travel: TravelService) {}

  @Get('me')
  me(@Request() req: AuthedRequest) {
    return this.travel.me(req.user);
  }

  @Get('customers')
  customers(@Request() req: AuthedRequest) {
    return this.travel.customers(req.user);
  }

  @Get('team-members')
  teamMembers(@Request() req: AuthedRequest) {
    return this.travel.teamMembers(req.user);
  }

  // Declared before any `:id` route.
  @Get('export')
  async export(@Request() req: AuthedRequest, @Res() res: Response, @Query() q: Record<string, string>) {
    sendWorkbook(res, `travel-${rangeStamp(q.from, q.to)}.xlsx`, await this.travel.export(req.user, q));
  }

  @Get()
  list(@Request() req: AuthedRequest, @Query() q: Record<string, string>) {
    return this.travel.list(req.user, q);
  }

  // `face`: a Marketing employee's own photo on their first trip of the day (the face check).
  @Post('start')
  @UseInterceptors(FileFieldsInterceptor([{ name: 'photo', maxCount: 1 }, { name: 'face', maxCount: 1 }], upload))
  start(
    @Request() req: AuthedRequest, @Body() dto: StartTripDto,
    @UploadedFiles() files: { photo?: Express.Multer.File[]; face?: Express.Multer.File[] } = {},
  ) {
    return this.travel.start(req.user, dto, files.photo?.[0], files.face?.[0]);
  }

  @Post(':id/end')
  @UseInterceptors(FileFieldsInterceptor([{ name: 'photo', maxCount: 1 }, { name: 'receipt', maxCount: 1 }], upload))
  end(
    @Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: EndTripDto,
    @UploadedFiles() files: { photo?: Express.Multer.File[]; receipt?: Express.Multer.File[] } = {},
  ) {
    return this.travel.end(req.user, id, dto, files.photo?.[0], files.receipt?.[0]);
  }
}
